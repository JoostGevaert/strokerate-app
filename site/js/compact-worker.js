// Turns ended outings' recording pieces into one .parquet each, off the page's
// thread (see compactOuting in recorder.js).
import { compactHere, compactAllHere } from './recorder.js';

onmessage = async (e) => {
  const { n, outing, all } = e.data;
  try { postMessage({ n, r: all ? await compactAllHere() : await compactHere(outing) }); }
  catch (err) { postMessage({ n, err: String((err && err.message) || err) }); }
};
