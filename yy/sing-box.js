const { type, name } = $arguments
const compatible_outbound = {
  tag: 'COMPATIBLE',
  type: 'direct',
}

let compatible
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

config.outbounds.push(...outbounds)
if (endpoints.length > 0) {
  config.endpoints = [...(config.endpoints ?? []), ...endpoints]
}

// Route the tailnet through the Tailscale endpoint (only when the subscription has one)
const tailscale = endpoints.find(e => e.type === 'tailscale')
if (tailscale) setupTailscale(config, tailscale)

const auto_exclude_keywords = /解锁|失联|订阅|频道|网址|流量|重置|到期|过期|套餐/i

config.outbounds.map(i => {
  // Populate feature selectors with proxies
  if (['proxy', 'ssh', 'google', 'claude', 'polymarket', 'youtube', 'ai', '🚀 节点选择', '🅖  Google', '🔮 AI'].includes(i.tag)) {
    i.outbounds.push(...getTags(proxies, /feat/i))
  }
  if (['all', 'all-auto', 'GLOBAL'].includes(i.tag)) {
    i.outbounds.push(...getTags(proxies))
  }
  if (i.tag === '♻️ 自动选择') {
    i.outbounds.push(...getTags(proxies).filter(tag => !auto_exclude_keywords.test(tag)))
  }
  if (['hk', 'hk-auto', '🇭🇰 香港节点'].includes(i.tag)) {
    i.outbounds.push(...getTags(proxies, /港|hk|hongkong|kong kong|🇭🇰/i))
  }
  if (['tw', 'tw-auto'].includes(i.tag)) {
    i.outbounds.push(...getTags(proxies, /台|tw|taiwan|🇹🇼/i))
  }
  if (['jp', 'jp-auto', '🇯🇵 日本节点'].includes(i.tag)) {
    i.outbounds.push(...getTags(proxies, /日本|jp|japan|🇯🇵/i))
  }
  if (['sg', 'sg-auto', '🇸🇬 狮城节点'].includes(i.tag)) {
    i.outbounds.push(...getTags(proxies, /^(?!.*(?:us)).*(新|sg|singapore|🇸🇬)/i))
  }
  if (['us', 'us-auto', '🇺🇲 美国节点'].includes(i.tag)) {
    i.outbounds.push(...getTags(proxies, /美|us|unitedstates|united states|🇺🇸/i))
  }
})

config.outbounds.forEach(outbound => {
  if (Array.isArray(outbound.outbounds) && outbound.outbounds.length === 0) {
    if (!compatible) {
      config.outbounds.push(compatible_outbound)
      compatible = true
    }
    outbound.outbounds.push(compatible_outbound.tag);
  }
});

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

function getTags(proxies, regex) {
  return (regex ? proxies.filter(p => regex.test(p.tag)) : proxies).map(p => p.tag)
}
