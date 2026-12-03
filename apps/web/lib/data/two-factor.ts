import { queryOptions } from "@tanstack/react-query";
import { orpc } from "../orpc";

export const twoFactorQueryOptions = queryOptions({
	queryKey: ["two-factor"],
	queryFn: () => orpc.auth.twoFactor.status(),
});

export const startTwoFactorSetup = (password: string) =>
	orpc.auth.twoFactor.startSetup({ password });

export const enableTwoFactor = (code: string) =>
	orpc.auth.twoFactor.enable({ code });

export const disableTwoFactor = (input: { password: string; code: string }) =>
	orpc.auth.twoFactor.disable(input);

export const regenerateRecoveryCodes = (code: string) =>
	orpc.auth.twoFactor.regenerateRecoveryCodes({ code });
