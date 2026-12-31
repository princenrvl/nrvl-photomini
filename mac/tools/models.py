"""Converts the models in ../models to Core ML, into mac/Models. Run it through tools/models.sh.

The graphs are first simplified for one fixed input size, then rebuilt node by node. Weights are kept in 16 or 8
bits, and the distance model keeps its 4-bit weights exactly. Positions (sine and cosine) stay in 32 bits.
"""
import subprocess, sys, tempfile, warnings
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
import coremltools as ct
import coremltools.optimize.coreml as co
import numpy as np
import onnx
import onnxruntime as ort
from coremltools.converters.mil import Builder as mb
from coremltools.converters.mil.mil import types
from onnx import helper, numpy_helper as nh, TensorProto as T

warnings.filterwarnings('ignore')
MAC = Path(__file__).resolve().parent.parent
FROM, TO = MAC.parent / 'models', Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else MAC / 'Models'

def up(m):
    g=m.graph
    for i,t in enumerate(g.initializer):
        if t.data_type==T.FLOAT16: g.initializer[i].CopyFrom(nh.from_array(nh.to_array(t).astype(np.float32),t.name))
    for n in g.node:
        for a in n.attribute:
            if n.op_type=='Cast' and a.name=='to' and a.i==10: a.i=1
            if a.type==onnx.AttributeProto.TENSOR and a.t.data_type==T.FLOAT16: a.t.CopyFrom(nh.from_array(nh.to_array(a.t).astype(np.float32),a.t.name))
    for v in list(g.input)+list(g.output):
        if v.type.tensor_type.elem_type==10: v.type.tensor_type.elem_type=1
    del g.value_info[:]
    return m
def unquant(m):
    g=m.graph; init={t.name:nh.to_array(t) for t in g.initializer}
    for n in list(g.node):
        if n.op_type!='MatMulNBits': continue
        a={x.name:helper.get_attribute_value(x) for x in n.attribute}
        K,N,b,bits=a['K'],a['N'],a['block_size'],a['bits']; assert bits==4
        q=init[n.input[1]].reshape(N,-1,b//2); s=init[n.input[2]].astype(np.float32).reshape(N,-1); nb=q.shape[1]
        v=np.stack([q&15,q>>4],-1).reshape(N,nb,b).astype(np.float32)
        if len(n.input)>3 and n.input[3]:
            z=init[n.input[3]].reshape(N,-1); z=np.stack([z&15,z>>4],-1).reshape(N,-1)[:,:nb].astype(np.float32)
        else: z=np.full((N,nb),8,np.float32)
        w=((v-z[...,None])*s[...,None]).reshape(N,-1)[:,:K].T
        name=n.output[0]+'_w'; g.initializer.append(nh.from_array(np.ascontiguousarray(w),name))
        assert len(n.input)<5 or not n.input[4]
        k=list(g.node).index(n); g.node.remove(n); g.node.insert(k,helper.make_node('MatMul',[n.input[0],name],[n.output[0]],name=n.name))
    used={i for n in g.node for i in n.input}
    for t in [t for t in g.initializer if t.name not in used]: g.initializer.remove(t)
    return m
def bake(m):
    # every point PhotoMini sends means "this belongs to it"
    g=m.graph; g.initializer.append(nh.from_array(np.ones((1,1,1),np.int64),'input_labels'))
    for v in [v for v in g.input if v.name=='input_labels']: g.input.remove(v)
    return m
# Weights stored in 8 bits, one scale for each channel. Masks stay 99.5% the same. The two small models lose more and save little.
EIGHT={'end','point','both','box'}
CONSTFOLD={'Add':np.add,'Mul':np.multiply,'Sub':np.subtract,'Div':np.divide}
def rebuilt(a):
    """The table of positions is a small picture made bigger and a small tile repeated, so three small matrices hold all of it."""
    assert a.shape[0] == 1 and a.shape[2] == a.shape[3], a.shape # channels, rows, columns
    t = a[0].astype(np.float64); r = 16
    rows, columns = (np.linalg.svd(x.reshape(len(x), -1), full_matrices=False)[0][:, :r] for x in (t.transpose(1, 0, 2), t.transpose(2, 0, 1)))
    small = np.einsum('hi,chw,wj->cij', rows, t, columns)
    assert np.abs(np.einsum('hi,cij,wj->chw', rows, small, columns) - t).max() < 2e-4
    x = mb.matmul(x=rows[None, None].astype(np.float32), y=small[None].astype(np.float32))
    return mb.matmul(x=x, y=columns.T[None, None].astype(np.float32))
def convert(path, out, quant=None, target=ct.target.macOS15):
    """Rebuilds a simplified graph as a Core ML program, one node at a time."""
    m=onnx.shape_inference.infer_shapes(onnx.load(path)); g=m.graph
    v={t.name:nh.to_array(t) for t in g.initializer}
    sh={x.name:[d.dim_value for d in x.type.tensor_type.shape.dim] for x in list(g.value_info)+list(g.input)+list(g.output)}
    # everything that leads to a sine or cosine stays in 32 bits, because 16 bits cannot hold positions exactly
    maker={o:n for n in g.node for o in n.output}; exact=set(); todo=[n for n in g.node if n.op_type in('Sin','Cos')]
    while todo:
        n=todo.pop()
        if n.output[0] in exact: continue
        exact.add(n.output[0]); todo+=[maker[i] for i in n.input if i in maker]
    names=[x.name for x in g.input if 0 not in sh[x.name]]
    def body(*a):
        for n,x in zip(names,a): v[n]=x
        gone=set(n for n,s in sh.items() if 0 in s)
        def f32(x): return x.astype(np.float32) if isinstance(x,np.ndarray) and x.dtype==np.float64 else x
        def ints(x): return [int(i) for i in np.asarray(v[x]).ravel()]
        for k,n in enumerate(g.node):
            t=n.op_type; A={x.name:helper.get_attribute_value(x) for x in n.attribute}; o=n.output[0]; so=sh.get(o)
            if so is not None and 0 in so: gone.add(o); continue
            I=[v.get(i) for i in n.input]; nm=('exact_' if o in exact else 'n_')+str(k)
            if t=='ScatterND' and n.input[1] in v and 0 in np.shape(I[1]): v[o]=I[0]; continue
            if t=='ScatterND' and n.input[2] in gone: v[o]=I[0]; continue
            if all(isinstance(x,np.ndarray) for x in I if x is not None) and t in CONSTFOLD: v[o]=CONSTFOLD[t](*I); continue
            if t=='Add' and isinstance(I[1],np.ndarray) and I[1].size>5e6: I[1]=rebuilt(I[1])
            if t in('Add','Sub','Mul'): r=getattr(mb,t.lower())(x=f32(I[0]),y=f32(I[1]),name=nm)
            elif t=='Div': r=mb.real_div(x=f32(I[0]),y=f32(I[1]),name=nm)
            elif t=='Pow': r=mb.pow(x=I[0],y=f32(I[1]),name=nm)
            elif t in('Sqrt','Sin','Cos','Relu','Sigmoid','Erf'): r=getattr(mb,t.lower())(x=I[0],name=nm)
            elif t=='Cast': r=I[0]
            elif t=='MatMul':
                if quant and n.input[1] in quant:
                    q,s,z=quant[n.input[1]]
                    w=mb.constexpr_blockwise_shift_scale(data=q.astype(types.np_uint4_dtype),scale=s.astype(np.float16),offset=z.astype(types.np_uint4_dtype))
                    r=mb.cast(x=mb.linear(x=mb.cast(x=I[0],dtype='fp16'),weight=w,name=nm),dtype='fp32')
                else: r=mb.matmul(x=I[0],y=I[1],name=nm)
            elif t=='LayerNormalization': r=mb.layer_norm(x=I[0],axes=[-1],gamma=I[1],beta=I[2],epsilon=np.float32(A['epsilon']),name=nm)
            elif t=='Softmax': r=mb.softmax(x=I[0],axis=A['axis'],name=nm)
            elif t=='ReduceMean': r=mb.reduce_mean(x=I[0],axes=list(A['axes']),keep_dims=bool(A['keepdims']),name=nm)
            elif t=='ReduceSum': r=mb.reduce_sum(x=I[0],axes=ints(n.input[1]),keep_dims=bool(A['keepdims']),name=nm)
            elif t=='Reshape': 
                s=so[1:] if len(so)==6 and so[0]==1 else so
                r=mb.reshape(x=I[0],shape=s,name=nm)
            elif t=='Transpose':
                p=list(A['perm'])
                if len(p)==6: assert p[0]==0; p=[i-1 for i in p[1:]]
                r=mb.transpose(x=I[0],perm=p,name=nm)
            elif t=='Unsqueeze': r=mb.reshape(x=I[0],shape=so,name=nm)
            elif t=='Squeeze': r=mb.reshape(x=I[0],shape=so,name=nm)
            elif t=='Tile':
                assert all(i==1 for i in ints(n.input[1])); r=I[0]
            elif t=='Concat':
                xs=[f32(v[i]) for i in n.input if i in v and 0 not in np.shape(v[i])]; r=xs[0] if len(xs)==1 else mb.concat(values=xs,axis=A['axis'],name=nm)
            elif t=='Split':
                R=mb.split(x=I[0],num_splits=len(n.output),axis=A['axis'],name=nm)
                for o2,x in zip(n.output,R): v[o2]=x
                continue
            elif t=='Gather': r=mb.gather(x=I[0],indices=I[1].astype(np.int32) if I[1].ndim else np.int32(I[1]),axis=A['axis'],name=nm)
            elif t=='Slice':
                s=list(I[0].shape); b=[0]*len(s); e=list(s); st=[1]*len(s); ax=ints(n.input[3]) if len(n.input)>3 else range(len(ints(n.input[1])))
                for a_,b_,e_,k_ in zip(ax,ints(n.input[1]),ints(n.input[2]),ints(n.input[4]) if len(n.input)>4 else [1]*9):
                    b[a_]=b_+s[a_] if b_<0 else b_; e[a_]=min(s[a_],e_+s[a_] if e_<0 else e_); st[a_]=k_
                r=mb.slice_by_index(x=I[0],begin=b,end=e,stride=st,name=nm)
            elif t=='ScatterND': r=mb.scatter_nd(data=I[0],indices=I[1].astype(np.int32),updates=I[2],mode='update',name=nm)
            elif t=='Where':
                c=np.broadcast_to(I[0],so); r=mb.select(cond=c,a=np.broadcast_to(I[1],so).astype(np.float32) if isinstance(I[1],np.ndarray) else I[1],b=np.broadcast_to(I[2],so).astype(np.float32) if isinstance(I[2],np.ndarray) else I[2],name=nm)
            elif t=='Pad':
                p=ints(n.input[1]); h=len(p)//2; r=mb.pad(x=I[0],pad=[q for i in range(h) for q in (p[i],p[i+h])],mode='constant',constant_val=np.float32(0),name=nm)
            elif t=='MaxPool': r=mb.max_pool(x=I[0],kernel_sizes=list(A['kernel_shape']),strides=list(A['strides']),pad_type='valid',name=nm)
            elif t in('Conv','ConvTranspose'):
                p=A.get('pads',[0]*4); kw=dict(x=I[0],weight=I[1],strides=list(A['strides']),pad_type='custom',pad=[p[0],p[2],p[1],p[3]],dilations=list(A.get('dilations',[1,1])),groups=A.get('group',1),name=nm)
                if len(I)>2 and I[2] is not None: kw['bias']=I[2]
                r=(mb.conv if t=='Conv' else mb.conv_transpose)(**kw)
            elif t=='Resize':
                hw=so[2:]; mode=A['mode'].decode(); c=A['coordinate_transformation_mode'].decode(); same=I[0].shape[2:]
                if list(same)==list(hw): r=I[0]
                elif mode=='nearest': assert hw[0]%same[0]==0; r=mb.upsample_nearest_neighbor(x=I[0],scale_factor_height=hw[0]//same[0],scale_factor_width=hw[1]//same[1],name=nm)
                elif c=='align_corners': r=mb.resize_bilinear(x=I[0],target_size_height=hw[0],target_size_width=hw[1],sampling_mode='STRICT_ALIGN_CORNERS',name=nm)
                else: r=mb.upsample_bilinear(x=I[0],scale_factor_height=float(hw[0]/same[0]),scale_factor_width=float(hw[1]/same[1]),align_corners=False,half_pixel_centers=True,name=nm)
            else: raise Exception(t)
            want=so[1:] if so and len(so)==6 else so
            assert want is None or list(r.shape)==list(want),(k,t,r.shape,so)
            v[o]=r
        outs=[]
        for x in g.output:
            clean=x.name.replace('.','_'); outs.append(mb.identity(x=v[x.name],name=clean))
        return tuple(outs)
    args=','.join(n.replace('.','_') for n in names); space={'body':body}
    exec(f'def named({args}): return body({args})',space)
    prog=mb.program(input_specs=[mb.TensorSpec(shape=tuple(sh[n])) for n in names], opset_version=target)(space['named'])
    pre=ct.transform.FP16ComputePrecision(op_selector=lambda op: not op.name.startswith('exact_') and op.op_type not in('sin','cos'))
    passes=ct.PassPipeline.DEFAULT
    if path.endswith('start.onnx'): passes.set_options('common::const_elimination',{'skip_const_by_size':'100000'}) # or the table comes back
    ml=ct.convert(prog,convert_to='mlprogram',minimum_deployment_target=target,compute_precision=pre,skip_model_load=True,pass_pipeline=passes)
    if Path(out).stem in EIGHT: ml=co.linear_quantize_weights(ml,co.OptimizationConfig(global_config=co.OpLinearQuantizerConfig(mode='linear_symmetric',dtype='int8',granularity='per_channel')))
    ml.save(str(out))

def simplify(source, out, dims, fix=lambda m: m):
    """Fixes the input size and lets ONNX Runtime fold everything that no longer changes."""
    m = fix(up(onnx.load(str(FROM / source))))
    wide = out.with_suffix('.wide.onnx')
    onnx.save(m, str(wide))
    o = ort.SessionOptions()
    o.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    o.optimized_model_filepath = str(out)
    o.log_severity_level = 3
    for k, v in dims.items(): o.add_free_dimension_override_by_name(k, v)
    ort.InferenceSession(str(wide), o, providers=['CPUExecutionProvider'], disabled_optimizers=['MatMulAddFusion'])

B='/vision_encoder/backbone/'
def cut(m,ins,outs):
    """The part of the graph between `ins` and `outs`, both {old name: new name}."""
    g=m.graph; maker={o:n for n in g.node for o in n.output}; need=set(); todo=list(outs)
    while todo:
        x=todo.pop()
        if x in ins or x not in maker or id(maker[x]) in need: continue
        need.add(id(maker[x])); todo+=[i for i in maker[x].input if i]
    nodes=[]; new={**ins,**outs}
    for n in g.node:
        if id(n) not in need: continue
        c=onnx.NodeProto(); c.CopyFrom(n); c.input[:]=[new.get(i,i) for i in n.input]; c.output[:]=[new.get(o,o) for o in n.output]; nodes.append(c)
    return nodes
def model(m,nodes,ins,outs,path,more=()):
    used={i for n in nodes for i in n.input}; init=[t for t in m.graph.initializer if t.name in used]+list(more)
    v=lambda d:[helper.make_tensor_value_info(n,T.FLOAT,s) for n,s in d]
    r=helper.make_model(helper.make_graph(nodes,path.stem,v(ins),v(outs),init),opset_imports=m.opset_import); r.ir_version=m.ir_version; onnx.save(onnx.shape_inference.infer_shapes(r),str(path))
def narrow(a,rows):
    """The shape of one strip instead of the whole photo."""
    a=a.tolist()
    if len(a)==6: a[1]=rows
    elif a[0]==1024: a[0]=32*rows
    elif len(a)==4 and a[0]==1 and a[1]==a[2]: a[1]=a[1]*rows//32
    return np.array(a,np.int64)
def pieces(m,work,rows=2):
    """The photo reader in three parts: `start`, `strip` for every two rows of tiles, `end`. The NPU cannot be prepared for 1024 tiles at once."""
    k=32//rows; h=8*rows; P=B+'Add_1'; X=B+'blocks.3/Add_5_output_0'
    n=cut(m,{},{P:'p'}); n.append(helper.make_node('Split',['p'],[f's{i}' for i in range(k)],axis=2,num_outputs=k) if m.opset_import[0].version>=18 else helper.make_node('Split',['p'],[f's{i}' for i in range(k)],axis=2))
    model(m,n,[('pixel_values',[1,3,1024,1024])],[(f's{i}',[1,96,h,256]) for i in range(k)],work/'start.onnx')
    n=cut(m,{P:'s'},{X:'x','image_embeddings.0':'a','image_embeddings.1':'b'}); I={t.name:t for t in m.graph.initializer}; more=[]
    for c in n:
        if c.op_type=='Reshape':
            old=nh.to_array(I[c.input[1]]); new=narrow(old,rows)
            if c.output[0].startswith('image_embeddings.0'): new=np.array([1,32,h,256])
            if c.output[0].startswith('image_embeddings.1'): new=np.array([1,64,h//2,128])
            c.input[1]=c.output[0]+'_shape'; more.append(nh.from_array(new.astype(np.int64),c.input[1]))
    model(m,n,[('s',[1,96,h,256])],[('x',[1,h//4,64,384]),('a',[1,32,h,256]),('b',[1,64,h//2,128])],work/'strip.onnx',more)
    J=lambda q,o,ax:helper.make_node('Concat',[f'{q}{i}' for i in range(k)],[o],axis=ax)
    n=[J('x','xs',1),J('a','image_embeddings_0',2),J('b','image_embeddings_1',2)]+cut(m,{X:'xs'},{'image_embeddings.2':'image_embeddings_2'})
    model(m,n,[(f'{q}{i}',s) for q,s in(('x',[1,h//4,64,384]),('a',[1,32,h,256]),('b',[1,64,h//2,128])) for i in range(k)],[('image_embeddings_0',[1,32,256,256]),('image_embeddings_1',[1,64,128,128]),('image_embeddings_2',[1,256,64,64])],work/'end.onnx')

def four_bits():
    """The 4-bit weights of the distance model, untouched."""
    m, found = onnx.load(str(FROM / 'depth.onnx')), {}
    init = {t.name: nh.to_array(t) for t in m.graph.initializer}
    for n in m.graph.node:
        if n.op_type != 'MatMulNBits': continue
        a = {x.name: helper.get_attribute_value(x) for x in n.attribute}
        K, N, b = a['K'], a['N'], a['block_size']
        assert K % b == 0
        q = init[n.input[1]].reshape(N, -1, b // 2)
        nb = q.shape[1]
        v, s = np.stack([q & 15, q >> 4], -1).reshape(N, K), init[n.input[2]].reshape(N, nb)
        z = np.full((N, nb), 8, np.uint8)
        if len(n.input) > 3 and n.input[3]:
            z = init[n.input[3]].reshape(N, -1)
            z = np.stack([z & 15, z >> 4], -1).reshape(N, -1)[:, :nb]
        found[n.output[0] + '_w'] = (v, s, z)
    return found

one = {'batch_size': 1}
JOBS = {
    'encoder': ('vision_encoder_fp16.onnx', one, None),
    'point': ('prompt_encoder_mask_decoder.onnx', {**one, 'num_points_per_image': 1, 'num_boxes_per_image': 0}, bake),
    'both': ('prompt_encoder_mask_decoder.onnx', {**one, 'num_points_per_image': 1, 'num_boxes_per_image': 1}, bake),
    'box': ('prompt_encoder_mask_decoder.onnx', {**one, 'num_points_per_image': 0, 'num_boxes_per_image': 1}, None),
    'depth': ('depth.onnx', {**one, 'height': 518, 'width': 518}, unquant),
    'parts': ('parts.onnx', {}, None),
}
def job(name, work):
    source, dims, fix = JOBS[name]
    simplify(source, work / f'{name}.onnx', dims, fix or (lambda m: m))
    if name == 'encoder':
        pieces(onnx.shape_inference.infer_shapes(onnx.load(str(work / 'encoder.onnx'))), work)
        for part in ('start', 'strip', 'end'): convert(str(work / f'{part}.onnx'), work / f'{part}.mlpackage')
        return name
    convert(str(work / f'{name}.onnx'), work / f'{name}.mlpackage', four_bits() if name == 'depth' else None)
    return name

if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as t:
        work = Path(t)
        with ProcessPoolExecutor(3) as pool:
            for name in pool.map(job, JOBS, [work] * len(JOBS)): print('converted', name, flush=True)
        # One decoder with three ways to ask: a point, a box, or both. They share their weights.
        d = ct.utils.MultiFunctionDescriptor()
        for n in ('point', 'both', 'box'): d.add_function(str(work / f'{n}.mlpackage'), src_function_name='main', target_function_name=n)
        d.default_function_name = 'point'
        ct.utils.save_multifunction(d, str(work / 'decoder.mlpackage'))
        TO.mkdir(exist_ok=True)
        for n in ('start', 'strip', 'end', 'decoder', 'depth', 'parts'):
            subprocess.run(['xcrun', 'coremlcompiler', 'compile', str(work / f'{n}.mlpackage'), str(TO)], check=True, stdout=subprocess.DEVNULL)
