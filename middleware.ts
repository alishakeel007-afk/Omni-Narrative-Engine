import { type NextRequest } from 'next/server'
import { updateSession } from '@/lib/supabase/middleware'
import { NextResponse } from 'next/server'
import { rejectsCrossOriginMutation } from '@/lib/studio/request-origin'

export async function middleware(request: NextRequest) {
  if (request.nextUrl.pathname.startsWith('/api/studio') || request.nextUrl.pathname.startsWith('/api/admin')) {
    if (rejectsCrossOriginMutation(request.method, request.headers)) return NextResponse.json({ error: 'Cross-origin requests are not allowed.' }, { status: 403 })
    return NextResponse.next()
  }
  return await updateSession(request)
}

export const config = {
  matcher: [
    '/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|mp4|webm)$).*)',
    '/api/studio/:path*',
    '/api/admin/:path*',
  ],
}
