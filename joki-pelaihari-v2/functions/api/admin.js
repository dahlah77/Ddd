import handler from '../_shared/admin-handler.js';
import { runVercelHandler } from '../_shared/adapter.js';
export const onRequest = ({ request, env }) => runVercelHandler(handler, request, env);
