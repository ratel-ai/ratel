import { PageBody } from "@ratel/design-system/page-header";
import { Section } from "@ratel/design-system/section";
import { RetentionSection } from "@/components/console/org/RetentionSection";
import { getConfig } from "@/config";
import { requireOrganizationScope } from "@/lib/console/scope/organization-scope";
import { dataRetention, spanRetentionDays } from "@/lib/jobs/retention";

/**
 * Organization settings > General: the name and the address, read-only (the edition owns them),
 * and what the install deletes (data retention, D11).
 */
export async function OrgGeneralSettings({ slug }: { slug: string }) {
  const { organization } = await requireOrganizationScope(slug);
  const spans = spanRetentionDays();
  const retention = await dataRetention();
  const logs = getConfig().otel.logRetentionDays ?? spans;
  return (
    <PageBody className="*:min-w-0">
      <Section title="Organization">
        <dl className="grid max-w-md grid-cols-[6rem_minmax(0,1fr)] gap-x-4 gap-y-2 text-ui">
          <dt className="text-fg-subtle">Name</dt>
          <dd className="min-w-0 truncate text-fg">{organization.name}</dd>
          <dt className="text-fg-subtle">Address</dt>
          <dd className="min-w-0 truncate font-mono text-xs leading-5 text-fg">
            /org/{organization.slug}
          </dd>
        </dl>
      </Section>
      <RetentionSection decision={retention} days={{ spans, logs }} />
    </PageBody>
  );
}
