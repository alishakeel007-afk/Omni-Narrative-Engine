import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { getSafeRedirectPath } from '@/lib/auth-redirect'
import { authFailureKind } from '@/lib/auth/session-errors'

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({
            request,
          })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  // Validate the signature/expiry and refresh cookies when needed without
  // requiring a remote user lookup on every navigation.
  let userId: string | undefined;
  let authError: unknown;
  try {
    const result = await supabase.auth.getClaims();
    userId = !result.error ? result.data?.claims.sub : undefined;
    authError = result.error;
  } catch (error) {
    authError = error;
  }

  // The only authenticated surfaces: the project list and the four-step film
  // workflow. The story-engine routes that used to be here are gone.
  const protectedRoutes = ['/dashboard', '/character-studio', '/film', '/story', '/account', '/admin'];

  const pathname = request.nextUrl.pathname;
  const isProtectedRoute = protectedRoutes.some(route => pathname === route || pathname.startsWith(`${route}/`));

  // getClaims() above may have refreshed the session onto supabaseResponse. A
  // redirect that does not carry those cookies forward throws the refreshed
  // tokens away, which is what logs users out at random.
  const redirectKeepingSession = (url: URL) => {
    const response = NextResponse.redirect(url)
    for (const cookie of supabaseResponse.cookies.getAll()) {
      response.cookies.set(cookie.name, cookie.value, cookie)
    }
    return response
  }

  if (isProtectedRoute && !userId && authFailureKind(authError) === 'expired') {
    // Keep the query string: it carries things like the pending studio entry
    // id, which the visitor would otherwise lose by signing in.
    const target = `${pathname}${request.nextUrl.search}`
    const url = request.nextUrl.clone()
    url.pathname = '/auth'
    url.search = ''
    url.searchParams.set('next', target)
    return redirectKeepingSession(url)
  }

  const isAuthRoute = pathname === '/auth' || pathname === '/signup' || pathname === '/forgot-password';

  if (isAuthRoute && userId) {
    // Honour where the visitor was heading before being asked to sign in.
    // getSafeRedirectPath rejects off-site and auth-looping targets.
    const target = getSafeRedirectPath(request.nextUrl.searchParams.get('next'))
    const url = request.nextUrl.clone()
    url.search = ''
    const resolved = new URL(target, url)
    url.pathname = resolved.pathname
    url.search = resolved.search
    url.hash = resolved.hash
    return redirectKeepingSession(url)
  }

  return supabaseResponse
}
