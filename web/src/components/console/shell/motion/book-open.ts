import { createLucideIcon } from "lucide-react";

const LEFT_PAGE = "M12 5a5 5 0 0 0-4-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 1.999 2H8a5 5 0 0 1 4 2";
const RIGHT_PAGE =
  "M12 5a5 5 0 0 1 4-1.998L20.001 3A2 2 0 0 1 22 5v12a2 2 0 0 1-1.999 2H16a5 5 0 0 0-4 2";

export const MotionBookOpen = createLucideIcon("motion-book-open", [
  ["path", { d: LEFT_PAGE, className: "nv-book-open-left", key: "left" }],
  ["path", { d: RIGHT_PAGE, className: "nv-book-open-right", key: "right" }],
  ["path", { d: "M12 5v16", className: "nv-book-open-spine", key: "spine" }],
  ["path", { d: RIGHT_PAGE, className: "nv-book-open-page-a", opacity: "0", key: "page-a" }],
  ["path", { d: RIGHT_PAGE, className: "nv-book-open-page-b", opacity: "0", key: "page-b" }],
  [
    "path",
    {
      d: "M15 9h4",
      pathLength: 1,
      className: "nv-book-open-line-a",
      opacity: "0",
      key: "line-a",
    },
  ],
  [
    "path",
    {
      d: "M15 13h3.2",
      pathLength: 1,
      className: "nv-book-open-line-b",
      opacity: "0",
      key: "line-b",
    },
  ],
  [
    "path",
    {
      d: "M12 3.5v3M10.5 5h3",
      className: "nv-book-open-spark",
      opacity: "0",
      key: "spark",
    },
  ],
]);
