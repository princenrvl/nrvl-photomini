// GitHub serves files from several addresses, and one of them can be out of reach.
// `forget` drops the remembered address, because a plain retry would go back to the same one.
exports.retry = async (job, forget, pause = 1000, tries = 6) => {
  for (let n = 1; ; n++) {
    try { return await job(); } catch (error) {
      if (n === tries || !error.message.includes('net::ERR_')) throw error;
      await forget();
      await new Promise(r => setTimeout(r, pause));
    }
  }
};
