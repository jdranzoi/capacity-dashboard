import { Suspense } from 'react'
import { redirect } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { createAuthClient } from '@/lib/supabase/server'
import { decideAuthorization } from './actions'

type SearchParams = Promise<{ authorization_id?: string; error?: string }>

/**
 * OAuth consent for MCP clients (claude.ai, Claude Code). Supabase Auth sends the
 * browser here with an authorization_id; the signed-in user approves or denies,
 * and Auth returns them to the client with a code or an access_denied error.
 */
export default function OAuthConsentPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4">
      <div data-slot="oauth-consent" className="flex w-full max-w-sm flex-col gap-6">
        <div className="flex flex-col gap-1 text-center">
          <h1 className="text-2xl font-semibold tracking-tight">Workforce Intelligence</h1>
          <p className="text-sm text-muted-foreground">Mira Commerce · Engineering</p>
        </div>
        <Suspense fallback={<ConsentSkeleton />}>
          <ConsentCard searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  )
}

async function ConsentCard({ searchParams }: { searchParams: SearchParams }) {
  const { authorization_id: authorizationId, error: decisionError } = await searchParams
  if (!authorizationId) return <ConsentMessage>This page opens from an app that asks to connect. The link has no authorization request.</ConsentMessage>

  const supabase = await createAuthClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(`/oauth/consent?authorization_id=${authorizationId}`)}`)
  }

  const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId)
  if (error || !data) {
    return <ConsentMessage>This authorization request is invalid or has expired. Start the connection again from the app.</ConsentMessage>
  }
  // Already approved for this client: Auth returns straight to it.
  if (!('authorization_id' in data)) redirect(data.redirect_url)

  return (
    <div data-slot="oauth-consent-card" className="flex flex-col gap-5 rounded-lg border border-border bg-card p-6">
      <div className="flex flex-col gap-1.5">
        <p className="text-sm text-muted-foreground">Connection request</p>
        <p className="text-lg font-medium leading-snug">
          <span className="font-semibold">{data.client.name || 'An application'}</span> wants to read workforce data as you.
        </p>
      </div>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">Account</dt>
        <dd className="truncate font-mono text-xs leading-5">{data.user.email}</dd>
        <dt className="text-muted-foreground">Returns to</dt>
        <dd className="truncate font-mono text-xs leading-5">{data.redirect_uri}</dd>
      </dl>

      <p className="text-xs leading-relaxed text-muted-foreground">
        The app gets read-only access to the data your role allows. Every request is recorded.
      </p>

      {decisionError && (
        <p className="text-xs text-destructive">The decision could not be saved. Try again.</p>
      )}

      <form action={decideAuthorization} className="flex gap-2">
        <input type="hidden" name="authorization_id" value={data.authorization_id} />
        <Button type="submit" name="decision" value="deny" variant="outline" className="flex-1">
          Deny
        </Button>
        <Button type="submit" name="decision" value="approve" className="flex-1">
          Allow
        </Button>
      </form>
    </div>
  )
}

function ConsentMessage({ children }: { children: React.ReactNode }) {
  return (
    <p data-slot="oauth-consent-message" className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
      {children}
    </p>
  )
}

function ConsentSkeleton() {
  return (
    <div className="flex flex-col gap-4 rounded-lg border border-border bg-card p-6">
      <Skeleton className="h-4 w-32" />
      <Skeleton className="h-6 w-full" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-9 w-full" />
    </div>
  )
}
