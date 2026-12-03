import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ConfirmButton } from "#/components/confirm-button";
import { Button } from "#/components/ui/button";
import { FieldGroup } from "#/components/ui/field";
import { toast } from "#/components/ui/toast";
import { useAppForm } from "#/hooks/form";
import {
	instanceBackupsQueryOptions,
	type OffsiteStatus,
	testOffsiteBackups,
	updateOffsiteBackups,
} from "#/lib/data/instance";
import { toastError } from "#/lib/errors";

const formatTime = (timestamp: number) =>
	new Intl.DateTimeFormat(undefined, {
		dateStyle: "medium",
		timeStyle: "short",
	}).format(timestamp);

const visibleValues = (offsite: OffsiteStatus) => ({
	endpoint: offsite.endpoint,
	bucket: offsite.bucket,
	region: offsite.region,
	prefix: offsite.prefix,
	accessKeyId: "",
	secretAccessKey: "",
});

function LastCopy({ offsite }: { offsite: OffsiteStatus }) {
	const { last } = offsite;
	return (
		<p className="text-sm" role="status">
			{offsite.uploading
				? `Copying to ${offsite.bucket}…`
				: !last
					? "No backup has been copied yet."
					: last.ok
						? `Last copied ${formatTime(last.at)}: ${last.file}`
						: `Copying failed ${formatTime(last.at)}: ${last.error}`}
		</p>
	);
}

export function OffsiteBackups({ offsite }: { offsite: OffsiteStatus }) {
	const queryClient = useQueryClient();
	const [testing, setTesting] = useState(false);
	const [removing, setRemoving] = useState(false);

	const show = (data: Awaited<ReturnType<typeof updateOffsiteBackups>>) => {
		queryClient.setQueryData(instanceBackupsQueryOptions.queryKey, data);
		form.reset(visibleValues(data.offsite));
	};

	const form = useAppForm({
		defaultValues: visibleValues(offsite),
		onSubmit: async ({ value }) => {
			try {
				show(await updateOffsiteBackups(value));
				toast({ type: "success", description: "Backup storage saved." });
			} catch (e) {
				toastError(e);
			}
		},
	});

	const test = async () => {
		setTesting(true);
		try {
			const { bucket } = await testOffsiteBackups();
			toast({
				type: "success",
				description: `smelp can write backups to ${bucket}.`,
			});
		} catch (e) {
			toastError(e);
		} finally {
			setTesting(false);
		}
	};

	const remove = async () => {
		setRemoving(true);
		try {
			show(await updateOffsiteBackups(null));
		} catch (e) {
			toastError(e);
		} finally {
			setRemoving(false);
		}
	};

	const testButton = offsite.source && (
		<Button variant="outline" disabled={testing} onClick={() => test()}>
			{testing ? "Testing…" : "Test connection"}
		</Button>
	);

	return (
		<section
			aria-labelledby="offsite-backups"
			className="space-y-3 border-t pt-3"
		>
			<div>
				<h3 id="offsite-backups" className="text-sm font-semibold">
					Copy to S3-compatible storage
				</h3>
				<p className="text-card-foreground/70">
					Each backup is also uploaded to a bucket, such as AWS S3, Backblaze
					B2, Cloudflare R2 or MinIO, so it survives losing this server. Copies
					of scheduled backups are pruned to the same number to keep.
				</p>
			</div>
			{offsite.source === "environment" ? (
				<>
					<p className="text-sm [overflow-wrap:anywhere]">
						Set by BACKUP_S3_* variables on the server: bucket{" "}
						<strong>{offsite.bucket}</strong>
						{offsite.prefix && <>, folder {offsite.prefix}</>}
						{offsite.endpoint && <>, at {offsite.endpoint}</>}.
					</p>
					<div className="flex justify-end">{testButton}</div>
				</>
			) : (
				<form
					onSubmit={(e) => {
						e.preventDefault();
						form.handleSubmit();
					}}
					className="space-y-3"
				>
					<FieldGroup className="sm:grid sm:grid-cols-2">
						<form.AppField
							name="endpoint"
							children={(field) => (
								<field.TextField label="Endpoint" autoComplete="off" />
							)}
						/>
						<form.AppField
							name="bucket"
							children={(field) => (
								<field.TextField label="Bucket" autoComplete="off" />
							)}
						/>
						<form.AppField
							name="region"
							children={(field) => (
								<field.TextField label="Region" autoComplete="off" />
							)}
						/>
						<form.AppField
							name="prefix"
							children={(field) => (
								<field.TextField label="Folder" autoComplete="off" />
							)}
						/>
						<form.AppField
							name="accessKeyId"
							children={(field) => (
								<field.TextField
									label="Access key ID"
									type="password"
									autoComplete="off"
								/>
							)}
						/>
						<form.AppField
							name="secretAccessKey"
							children={(field) => (
								<field.TextField
									label="Secret access key"
									type="password"
									autoComplete="new-password"
								/>
							)}
						/>
					</FieldGroup>
					<p className="text-xs text-muted-foreground">
						{offsite.accessKeyIdSet && offsite.secretAccessKeySet
							? "The keys are saved and never shown. Leave them blank to keep them."
							: "Leave the endpoint blank for AWS. The region is only needed by services that ask for one."}
					</p>
					<div className="flex flex-wrap items-center justify-end gap-2">
						{offsite.source === "settings" && (
							<ConfirmButton
								title="Stop copying backups?"
								description="New backups stay on this server only. Copies already in the bucket are kept."
								confirmLabel="Stop copying"
								buttonLabel="Remove"
								disabled={removing}
								onConfirm={() => remove()}
							/>
						)}
						{testButton}
						<form.Subscribe selector={(state) => state.isSubmitting}>
							{(isSubmitting) => (
								<Button type="submit" disabled={isSubmitting}>
									Save
								</Button>
							)}
						</form.Subscribe>
					</div>
				</form>
			)}
			{offsite.source && <LastCopy offsite={offsite} />}
		</section>
	);
}
