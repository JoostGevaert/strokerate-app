// The publish Worker's entry point; everything it does is in publish.js.
// Only handlers may be exported from here (workerd rejects other exports).
import { handle } from './publish.js';
import thumbnail from './thumbnail.png'; // the collection's thumbnail (wrangler.toml [[rules]]: Data)

export default { fetch: (req, env) => handle(req, env, { thumbnail }) };
