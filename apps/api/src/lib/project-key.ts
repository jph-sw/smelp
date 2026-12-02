// A project key prefixes its work item keys and appears in URLs, so it is kept
// to an uppercase letter and then 1 to 4 uppercase letters or digits. Workspace
// slugs are lowercase, so a key can never take a workspace's auth_space id.
export const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9]{1,4}$/;

export const PROJECT_KEY_RULE =
	"A project key is 2 to 5 characters: an uppercase letter, then uppercase letters or digits, like ABC or WEB2.";
