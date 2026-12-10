/**
 * What an accepted card touched, for the Overview's side column (`overviewSetup`): every row
 * there names what it shows (`data-entity="alert:<id> tool:<name>"`), and an effect lights its
 * rows up. A thing the column does not list yet (an alert just created, with no data) carries a
 * label for a row of its own.
 */
export type PageEffect = {
  entity: string;
  change: "created" | "updated" | "resolved" | "mentioned";
  /** The row to show when the column has none for it yet: an alert just created. */
  label?: string;
};

type AppliedCard = {
  status: string;
  outcome: "accepted" | "rejected" | null;
  action: { operationId: string; params: Record<string, unknown> } | null;
  result: unknown;
};

export function cardEffects(card: AppliedCard): PageEffect[] {
  if (card.status !== "resolved" || card.outcome !== "accepted" || !card.action) return [];
  const result = objectOf(card.result);
  if (card.action.operationId === "change_alert") {
    const id = stringOf(result.alertId);
    if (!id) return [];
    const entity = `alert:${id}`;
    switch (card.action.params.action) {
      case "create": {
        const name = stringOf(objectOf(result.alert).name);
        return [{ entity, change: "created", ...(name ? { label: name } : {}) }];
      }
      case "delete":
        return [{ entity, change: "resolved" }];
      default:
        return [{ entity, change: "updated" }];
    }
  }
  return [];
}

function objectOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function stringOf(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}
