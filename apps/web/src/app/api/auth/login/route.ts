import { NextResponse, type NextRequest } from 'next/server';
import {
  computeExpectedSessionToken,
  SESSION_COOKIE_NAME,
  verifyPassword,
} from '@/lib/auth';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { password?: string };
    const password = body.password ?? '';

    if (!verifyPassword(password)) {
      return NextResponse.json(
        { error: 'Contraseña incorrecta' },
        { status: 401 }
      );
    }

    const token = await computeExpectedSessionToken();
    const res = NextResponse.json({ ok: true });

    res.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 60 * 60 * 24 * 14, // 14 días
    });

    return res;
  } catch {
    return NextResponse.json(
      { error: 'Solicitud inválida' },
      { status: 400 }
    );
  }
}
