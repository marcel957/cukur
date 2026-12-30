// Vercel Serverless Function entrypoint. Vercel only discovers functions inside `api/`;
// `app.mjs` at the repo root builds the Express app and is reused here.
import app from '../app.mjs';

export default app;
