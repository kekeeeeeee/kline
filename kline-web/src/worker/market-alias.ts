/** 清理子路由别名，避免 Hono 恢复父 app 的 /api 路径前缀。保留方法、查询、Cookie、来源校验等信息。 */
export function stripAliasPrefix(request: Request, name: string): Request {
  const url = new URL(request.url);
  if (url.pathname !== `/api/${name}`) throw new Response('not an allowed alias', { status: 400 });
  url.pathname = `/${name}`;
  return new Request(url, request);
}
