const { type, name } = $arguments
let config = JSON.parse($files[0])
let proxies = await produceArtifact({
  name,
  type: /^1$|col/i.test(type) ? 'collection' : 'subscription',
  platform: 'sing-box',
  produceType: 'internal',
})

// sing-box requires wireguard/tailscale to live in top-level `endpoints`, not `outbounds`
const endpoint_types = ['wireguard', 'tailscale']
const endpoints = proxies.filter(p => endpoint_types.includes(p.type))
const outbounds = proxies.filter(p => !endpoint_types.includes(p.type))

const groups = [...config.outbounds]
config.outbounds.push(...outbounds)
if (endpoints.length > 0) {
  config.endpoints = [...(config.endpoints ?? []), ...endpoints]
}

// Route the tailnet through the Tailscale endpoint (only when the subscription has one)
const tailscale = endpoints.find(e => e.type === 'tailscale')
if (tailscale) setupTailscale(config, tailscale)

// Only subscription exits belong in pools. Keep tailnet and metadata out of probes.
const metadata = /失联|订阅|频道|网址|剩余流量|流量重置|到期|过期|套餐/i
const tags = proxies.filter(p => !['tailscale', 'direct', 'block', 'dns', 'selector', 'urltest'].includes(p.type)
  && !metadata.test(p.tag)).map(p => p.tag)
if (!tags.length) throw new Error('订阅中没有可用的代理节点')

const filters = {
  LowLatency: /\[FAST\]/i,
  Stable: /\[STABLE\]|feat/i,
  Bandwidth: /\[MEDIA\]/i,
  Residential: /\[RES\]|家宽|住宅/i,
  HK: /港|🇭🇰|hong\s*kong|\bhk(?=\d|\b)/i,
  TW: /台湾|台灣|台北|🇹🇼|taiwan|\btw(?=\d|\b)/i,
  JP: /日本|东京|大阪|🇯🇵|japan|\bjp(?=\d|\b)/i,
  SG: /新加坡|狮城|🇸🇬|singapore|\bsg(?=\d|\b)/i,
  US: /美国|美國|洛杉矶|🇺🇸|united\s*states|\busa?(?=\d|\b)/i,
}
const fast = tags.filter(tag => filters.LowLatency.test(tag))
const empty = new Set()
for (const group of groups) {
  const filter = filters[group.tag]
  if (group.tag === 'Manual') group.outbounds = tags
  if (!filter) continue
  const matches = tags.filter(tag => filter.test(tag))
  if (matches.length) group.outbounds = matches
  else if (['Stable', 'LowLatency'].includes(group.tag)) group.outbounds = tags
  else if (group.tag === 'Bandwidth') group.outbounds = fast.length ? fast : tags
  else empty.add(group.tag)
}

// Hide unavailable regions and residential exits instead of silently going direct.
config.outbounds = config.outbounds.filter(g => !groups.includes(g) || !empty.has(g.tag))
for (const group of groups) {
  if (group.type !== 'selector') continue
  group.outbounds = group.outbounds.filter(tag => !empty.has(tag))
  if (group.tag === 'AI') group.outbounds.push(...tags.filter(tag => /\[AI\]/i.test(tag)))
}

$content = JSON.stringify(config, null, 2)

function setupTailscale(config, ts) {
  // Sub-Store drops wireguard_dialer during export. This node uses the control proxy for UDP too.
  if (ts.tag === 'Tailscale' && ts.detour && ts.wireguard_dialer == null &&
      !ts.listen_port && ts.relay_server_port == null) {
    ts.wireguard_dialer = { detour: ts.detour }
  }

  const dnsTag = 'ts'
  const tailnet = ['100.64.0.0/10', 'fd7a:115c:a1e0::/48']

  // Reach the control plane / DERP over IPv4 only: many proxy nodes can't egress IPv6,
  // and tailscale then retries the v6 address forever ("missing Tailscale IPv4 address").
  const resolver = config.route?.default_domain_resolver?.server
  if (resolver && !ts.domain_resolver) {
    ts.domain_resolver = { server: resolver, strategy: 'ipv4_only' }
  }

  // MagicDNS: resolve *.ts.net via the tailnet; must precede the fakeip rule
  config.dns.servers.push({ type: 'tailscale', tag: dnsTag, endpoint: ts.tag })
  config.dns.rules.unshift({ domain_suffix: ['ts.net'], action: 'route', server: dnsTag })

  // Tailnet IPs are inside 100.64.0.0/10 (CGNAT), which ip_is_private matches,
  // so these rules must come before it or the traffic goes out direct.
  const rules = config.route.rules
  let idx = rules.findIndex(r => r.ip_is_private === true)
  if (idx < 0) idx = rules.findIndex(r => r.action === 'hijack-dns') + 1
  rules.splice(idx, 0,
    { domain_suffix: ['ts.net'], action: 'resolve', server: dnsTag },
    { ip_cidr: tailnet, action: 'route', outbound: ts.tag },
  )
}
