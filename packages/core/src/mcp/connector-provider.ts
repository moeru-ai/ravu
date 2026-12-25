import type { OAuthClientInformationContext, OAuthClientMetadata, OAuthClientProvider, OAuthDiscoveryState, StoredOAuthClientInformation, StoredOAuthTokens } from '@modelcontextprotocol/client'

import type { ConnectorRecord, ConnectorStore } from './connector-store'

import { randomUUID } from 'node:crypto'

export class ConnectorProvider implements OAuthClientProvider {
  readonly url: string
  get clientMetadata(): OAuthClientMetadata {
    const redirect = this.redirectUrl
    return {
      client_name: 'ravu',
      redirect_uris: redirect === undefined
        ? []
        : [redirect],
    }
  }

  get redirectUrl(): string | undefined {
    return this.redirect ?? this.record().redirectUrl
  }

  private login: undefined | URL
  private readonly name: string

  private redirect: string | undefined

  private readonly store: ConnectorStore

  constructor(store: ConnectorStore, name: string, url: string) {
    this.store = store
    this.name = name
    this.url = url
  }

  authorizationServerUrl(): string | undefined {
    return this.record().authorizationServerUrl
  }

  beginLogin(redirectUrl: string): void {
    this.redirect = redirectUrl
    this.login = undefined
    this.save({
      redirectUrl,
      state: randomUUID(),
    })
  }

  checkState(params: URLSearchParams): void {
    const expected = this.record().state
    const received = params.get('state')
    if (expected === undefined || received !== expected)
      throw new Error(`The login callback for '${this.name}' does not match the login that was started.`)
  }

  clientInformation(_ctx?: OAuthClientInformationContext): StoredOAuthClientInformation | undefined {
    return this.record().clientInformation
  }

  codeVerifier(): string {
    const verifier = this.record().codeVerifier
    if (verifier === undefined)
      throw new Error(`The login for '${this.name}' has no PKCE verifier.`)
    return verifier
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this.record().discoveryState
  }

  finishLogin(): void {
    this.save({ state: undefined })
  }

  invalidateCredentials(scope: 'all' | 'client' | 'discovery' | 'tokens' | 'verifier'): void {
    const cleared = {
      authorizationServerUrl: undefined,
      clientInformation: undefined,
      codeVerifier: undefined,
      discoveryState: undefined,
      state: undefined,
      tokens: undefined,
    }
    this.save(scope === 'all'
      ? cleared
      : {
          ...(scope === 'client' && { clientInformation: cleared.clientInformation }),
          ...(scope === 'discovery' && { discoveryState: cleared.discoveryState }),
          ...(scope === 'tokens' && { tokens: cleared.tokens }),
          ...(scope === 'verifier' && { codeVerifier: cleared.codeVerifier }),
        })
  }

  redirectToAuthorization(authorizationUrl: URL): void {
    this.login = authorizationUrl
  }

  saveAuthorizationServerUrl(authorizationServerUrl: string): void {
    this.save({ authorizationServerUrl })
  }

  saveClientInformation(clientInformation: StoredOAuthClientInformation): void {
    this.save({ clientInformation })
  }

  saveCodeVerifier(codeVerifier: string): void {
    this.save({ codeVerifier })
  }

  saveDiscoveryState(discoveryState: OAuthDiscoveryState): void {
    this.save({ discoveryState })
  }

  saveTokens(tokens: StoredOAuthTokens): void {
    this.save({ tokens })
  }

  state(): string {
    const record = this.record()
    if (record.state !== undefined)
      return record.state
    const state = randomUUID()
    this.save({ state })
    return state
  }

  takeLoginUrl(): undefined | URL {
    const login = this.login
    this.login = undefined
    return login
  }

  tokens(_ctx?: OAuthClientInformationContext): StoredOAuthTokens | undefined {
    return this.record().tokens
  }

  private record(): ConnectorRecord {
    return this.store.read(this.name) ?? { url: this.url }
  }

  private save(patch: Partial<ConnectorRecord>): void {
    this.store.save(this.name, {
      ...this.record(),
      ...patch,
      url: this.url,
    })
  }
}
