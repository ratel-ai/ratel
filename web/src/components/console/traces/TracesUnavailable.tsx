import { PageBody } from "@ratel/design-system/page-header";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";

/** No database yet (a fresh local setup): the body says so in place of its data, under the page's header. */
export function TracesUnavailable() {
  return (
    <PageBody wide>
      <DatabaseUnavailableNotice>
        Traces show up here once setup finishes.
      </DatabaseUnavailableNotice>
    </PageBody>
  );
}
