import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

// Addresses a request from smelp must not reach unless the instance admin says
// so: this machine, the private network around it, cloud metadata services and
// ranges that never route on the internet.
const blocked = new BlockList();
for (const [network, prefix] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 4],
	["240.0.0.0", 4],
] as const) {
	blocked.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
	["::", 128],
	["::1", 128],
	// NAT64 and 6to4 can carry a private IPv4 address. IPv4 written as IPv6
	// (::ffff:a.b.c.d) is checked against the IPv4 ranges by BlockList itself.
	["64:ff9b::", 96],
	["2002::", 16],
	["100::", 64],
	["2001:db8::", 32],
	["fc00::", 7],
	["fe80::", 10],
	["ff00::", 8],
] as const) {
	blocked.addSubnet(network, prefix, "ipv6");
}

/** Whether the instance admin lets webhooks reach private and loopback addresses. */
export const allowsPrivateAddresses = () =>
	process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES === "true";

export function isPrivateAddress(address: string) {
	const family = isIP(address);
	if (family === 0) return true;
	return blocked.check(address, family === 4 ? "ipv4" : "ipv6");
}

/**
 * Why smelp won't send to this address, or null when it may. The host is
 * looked up, so a name that points at a private address is refused too.
 */
export async function outboundRefusal(url: string): Promise<string | null> {
	const parsed = URL.parse(url);
	if (!parsed || !/^https?:$/.test(parsed.protocol)) {
		return "Only http and https addresses can be used";
	}
	if (allowsPrivateAddresses()) return null;
	const host = parsed.hostname.replace(/^\[|\]$/g, "");
	let addresses: string[];
	try {
		addresses = (await lookup(host, { all: true, verbatim: true })).map(
			(found) => found.address,
		);
	} catch {
		return `Couldn't find ${host}`;
	}
	if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
		return "This address is on a private network, which this instance doesn't allow";
	}
	return null;
}
