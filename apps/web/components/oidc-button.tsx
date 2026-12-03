import { useSuspenseQuery } from "@tanstack/react-query";
import { Button } from "#/components/ui/button";
import {
	oidcStartUrl,
	signInOptionsQueryOptions,
} from "#/lib/data/sign-in-options";

// One button for each single sign-on provider the server has set up. Plain links,
// since the whole page leaves for the provider and comes back signed in.
export function OidcButtons({
	invite,
	next,
}: {
	invite?: string;
	next?: string;
}) {
	const { data } = useSuspenseQuery(signInOptionsQueryOptions);
	return data.providers.map((provider) => (
		<Button
			key={provider.id}
			variant="outline"
			className="w-full"
			render={<a href={oidcStartUrl(provider.id, invite, next)} />}
		>
			{provider.label}
		</Button>
	));
}
