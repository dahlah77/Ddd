import handler from '../_shared/public-handler.js';
import { runVercelHandler } from '../_shared/adapter.js';
export const onRequest = ({ request, env }) => runVercelHandler(handler, request, env);
