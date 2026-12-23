// Vercel starts here, on the output of `pnpm build`: its own TypeScript step rejects code that our build accepts.
// It looks for a file that imports express.
import 'express';
export { default } from './dist/app.js';
