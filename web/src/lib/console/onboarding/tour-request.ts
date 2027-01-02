/**
 * Starts the guided tour from another part of the page: the setup's last card offers it.
 * `TourLauncher`, in the page's header, listens; without it nothing starts.
 */
export const TOUR_EVENT = "ratel:take-the-tour";

export function requestTour(): void {
  window.dispatchEvent(new Event(TOUR_EVENT));
}
