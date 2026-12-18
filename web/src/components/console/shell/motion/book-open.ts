import { createLucideIcon } from "lucide-react";

const PAGE =
  "M12 5a5 5 0 0 1 4-1.998L20.001 3A2 2 0 0 1 22 5v12a2 2 0 0 1-1.999 2H16a5 5 0 0 0-4 2";

export const MotionBookOpen = createLucideIcon("motion-book-open", [
  ["path", { d: "M12 5v16", className: "nv-book-spine", key: "spine" }],
  [
    "path",
    {
      d: "M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z",
      className: "nv-book-cover",
      key: "cover",
    },
  ],
  ["path", { d: PAGE, className: "nv-book-page nv-book-page-a", key: "page-a" }],
  ["path", { d: PAGE, className: "nv-book-page nv-book-page-b", key: "page-b" }],
]);
