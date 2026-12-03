'use server'

import { redirect } from 'next/navigation'
import { createAuthClient } from '@/lib/supabase/server'

/** Approves or denies an MCP client's OAuth request, then returns the browser to the client. */
export async function decideAuthorization(formData: FormData) {
  const authorizationId = String(formData.get('authorization_id') ?? '')
  const approve = formData.get('decision') === 'approve'
  if (!authorizationId) redirect('/oauth/consent')

  const supabase = await createAuthClient()
  const { data, error } = approve
    ? await supabase.auth.oauth.approveAuthorization(authorizationId, { skipBrowserRedirect: true })
    : await supabase.auth.oauth.denyAuthorization(authorizationId, { skipBrowserRedirect: true })

  if (error || !data) {
    redirect(`/oauth/consent?authorization_id=${encodeURIComponent(authorizationId)}&error=decision_failed`)
  }
  redirect(data.redirect_url)
}
