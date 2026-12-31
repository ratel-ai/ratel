import { type OnboardingTourStatus, shouldOfferTour } from "./tour-state";

/**
 * When the guided tour opens by itself: for a member who never left one, on a project that is set
 * up. It points at numbers, issues and cards, so before that it would cover the one thing that the
 * page asks for. Who used a card of the setup knows their way: for them it is settled, and stays a
 * button. In a support session it neither opens nor records.
 */
export type TourDeps = {
  supportSession: boolean;
  /** How this person left the tour, as it is stored. */
  stored(): Promise<unknown>;
};

export async function offersTour(
  { supportSession, stored }: TourDeps,
  project: { isDemo: boolean; setupOver(): Promise<boolean> },
): Promise<boolean> {
  if (supportSession || !shouldOfferTour(await stored())) return false;
  return project.isDemo || (await project.setupOver());
}

/** The person used a card of the setup. How they left a tour before stays. */
export async function settleTour(
  { supportSession, stored }: TourDeps,
  save: (status: OnboardingTourStatus) => Promise<void>,
): Promise<void> {
  if (!supportSession && shouldOfferTour(await stored())) await save("skipped");
}
