import { type PictureSize, RingPicture } from "@/components/console/agent/picture/RingPicture";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { fixRing } from "@/lib/views/home/pictures/fix-ring";

/**
 * The pictures of the cards inside a view (aliased by scripts/build.mts). A view reads no evidence,
 * so a card has only the picture that it carries: the ring of a fix's test.
 */
export function PictureDrawing({ card, ...size }: PictureSize & { card: NeedsYouCard }) {
  const picture = card.fix && fixRing(card.fix);
  return picture ? <RingPicture picture={picture} {...size} /> : null;
}
