import { NextResponse, type NextRequest } from 'next/server';
import {
  getAdminApiKey,
  getBackendBaseUrl,
  SESSION_COOKIE_NAME,
  verifySessionToken,
} from '@/lib/auth';

async function proxyRequest(
  req: NextRequest,
  context: { params: { path: string[] } }
) {
  const token = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  const ok = await verifySessionToken(token);

  if (!ok) {
    return NextResponse.json({ error: 'Sesión expirada o no autorizada' }, { status: 401 });
  }

  const subPath = context.params.path.join('/');
  const search = req.nextUrl.search || '';
  const targetUrl = `${getBackendBaseUrl()}/api/${subPath}${search}`;

  const headers = new Headers();
  headers.set('x-admin-key', getAdminApiKey());

  const contentType = req.headers.get('content-type');
  if (contentType) {
    headers.set('content-type', contentType);
  }

  const hasBody = !['GET', 'HEAD'].includes(req.method);
  const bodyBuffer = hasBody ? await req.arrayBuffer() : undefined;

  try {
    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers,
      body: bodyBuffer && bodyBuffer.byteLength > 0 ? bodyBuffer : undefined,
      cache: 'no-store',
    });

    const resHeaders = new Headers();
    const upstreamType = upstream.headers.get('content-type');
    if (upstreamType) {
      resHeaders.set('content-type', upstreamType);
    }

    const data = await upstream.arrayBuffer();
    return new NextResponse(data, {
      status: upstream.status,
      headers: resHeaders,
    });
  } catch {
    return NextResponse.json(
      {
        error:
          'No se pudo conectar con la API Express (http://localhost:4000). Verificá que el servidor backend esté corriendo.',
        code: 'BACKEND_UNREACHABLE',
      },
      { status: 502 }
    );
  }
}

export const GET = proxyRequest;
export const POST = proxyRequest;
export const PATCH = proxyRequest;
export const DELETE = proxyRequest;
