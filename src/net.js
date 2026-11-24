import { BlockList, isIP } from 'node:net';

// Home network, Tailscale (100.64/10) and loopback: the places a recovery may come from.
const local = new BlockList();
for (const [net, prefix] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16]]) {
  local.addSubnet(net, prefix, 'ipv4');
}
local.addSubnet('fc00::', 7, 'ipv6');
local.addSubnet('fe80::', 10, 'ipv6');
local.addAddress('::1', 'ipv6');

/** True for an address on the home network, Tailscale or this machine, never one from the internet. */
export function isLocalAddress(ip = '') {
  const plain = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  const family = isIP(plain);
  if (!family) return false;
  return local.check(plain, family === 4 ? 'ipv4' : 'ipv6');
}

/**
 * Parses FF_TRUSTED_PROXIES: comma-separated addresses or CIDR ranges whose X-Forwarded-* headers count,
 * or a hop count where every connection comes through that many proxies (Fly.io: 2). Empty trusts no one.
 */
export function parseTrustedProxies(value = '') {
  if (/^\s*\d+\s*$/.test(value)) {
    const hops = Number(value);
    if (hops < 1 || hops > 3) throw new Error(`FF_TRUSTED_PROXIES: “${value.trim()}” hops is out of range (1 to 3).`);
    // Fastify ignores a bare number here, so trust by position: the nearest `hops` connections.
    return (address, hop) => hop < hops;
  }
  const list = value.split(',').map((s) => s.trim()).filter(Boolean);
  for (const entry of list) {
    const [addr, prefix] = entry.split('/');
    const family = isIP(addr);
    const max = family === 4 ? 32 : 128;
    if (!family || (prefix !== undefined && !(/^\d+$/.test(prefix) && Number(prefix) <= max))) {
      throw new Error(`FF_TRUSTED_PROXIES: “${entry}” isn’t an address or CIDR range.`);
    }
  }
  return list.length ? list : false;
}
