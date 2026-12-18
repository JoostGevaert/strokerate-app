// The publish Worker's entry point; everything it does is in publish.js.
// Only handlers may be exported from here (workerd rejects other exports).
import { handle } from './publish.js';

export default { fetch: handle };
