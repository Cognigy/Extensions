// The region has to be a single host name label, e.g. "bru-2" (letters, digits and hyphens, no dots).
const REGION_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

// Cluster IDs are UUIDs, and Camunda only allows letters, digits, "-" and "_" in a Webhook ID.
const ID_PATTERN = /^[A-Za-z0-9_-]+$/;

// A missing or mistyped Connection field is treated like an empty one, so it gets the friendly message below.
const toText = (value: unknown): string => (typeof value === "string" ? value : "");

const cleanId = (value: unknown, name: string): string => {
	const id = toText(value).trim().replace(/^\/+|\/+$/g, "");
	if (!ID_PATTERN.test(id)) {
		throw new Error(`Invalid Camunda ${name} in the Connection: it may only contain letters, digits, hyphens and underscores`);
	}
	return id;
};

/**
 * Builds the Camunda SaaS inbound webhook connector URL, e.g.
 * https://bru-2.connectors.camunda.io/<clusterId>/inbound/<inboundId>
 *
 * The URL always points to a *.connectors.camunda.io host: a region such as "attacker.example/" would
 * otherwise move the fixed Camunda suffix into the URL path, and the API key and the conversation data
 * would be sent to a foreign host. Therefore anything other than a single host name label is rejected.
 * The cluster ID and the inbound ID have to be plain path segments as well ("..", "a/b" or "a?b" are rejected).
 *
 * The rejected value is deliberately not part of the error messages: they end up in the Flow log and in the
 * stored result, and a mistyped Connection could have an API key in one of these fields.
 */
export const buildInboundUrl = (region: string, clusterId: string, inboundId: string): string => {
	const cleanRegion = toText(region).trim().toLowerCase();
	if (!REGION_PATTERN.test(cleanRegion)) {
		throw new Error("Invalid Camunda region in the Connection: it must be a single host name label such as \"bru-2\"");
	}

	return `https://${cleanRegion}.connectors.camunda.io/${cleanId(clusterId, "cluster ID")}/inbound/${cleanId(inboundId, "inbound ID")}`;
};
