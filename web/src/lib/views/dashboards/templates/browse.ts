import { TEMPLATE_CATEGORIES, type TemplateCategory } from "@/lib/views/dashboards/templates/types";
import type { WidgetChart } from "@/lib/views/dashboards/types";

/**
 * Browse the dashboard templates (decision `templates-page`): search, a category, the order and
 * the pages. Pure, so the templates page and `list_dashboard_templates` give the same templates
 * in the same order.
 */

/** What browsing reads of a template. */
export interface BrowsableTemplate {
  name: string;
  description: string;
  category: TemplateCategory;
  tags: readonly string[];
  /** Every project gets it one time (Tools, Cost and Reliability). */
  isDefault: boolean;
  widgets: readonly { title: string; chart: WidgetChart }[];
}

/** What a person or an agent asks for. */
export interface BrowseQuery {
  search?: string;
  /** null or absent: every category. */
  category?: TemplateCategory | null;
  /** From 1. One out of range gives the nearest page. */
  page?: number;
  /** 0 or less: every match on one page. */
  pageSize?: number;
}

/** One page of matches, and what the page shows around it. */
export interface BrowseResult<T extends BrowsableTemplate> {
  items: T[];
  /** Matches of the search and the category. */
  total: number;
  /** The page shown: in range, from 1. */
  page: number;
  pageCount: number;
  pageSize: number;
  /** Each category of the templates, in the fixed order, with its matches of the search. */
  categories: { category: TemplateCategory; count: number }[];
}

/** The query as the page keeps it in its URL. */
export interface BrowseUrlQuery {
  search: string;
  category: TemplateCategory | null;
  page: number;
  pageSize: number;
}

/** Cards on a page: three rows of three. */
export const BROWSE_PAGE_SIZE = 9;
/** The page sizes a person may pick. */
export const BROWSE_PAGE_SIZES: readonly number[] = [BROWSE_PAGE_SIZE, 18, 36];
/** The URL parameters of the page's query. */
const BROWSE_KEYS: readonly string[] = ["q", "category", "page", "size"];
/** The longest search kept from the URL or an agent. */
export const MAX_BROWSE_SEARCH = 100;

/**
 * The matches of the search and the category, defaults first and then by name, and the page of
 * them that was asked for. The search matches the name, the description, a tag or a widget title,
 * with no case.
 */
export function browseTemplates<T extends BrowsableTemplate>(
  templates: readonly T[],
  { search = "", category = null, page = 1, pageSize = BROWSE_PAGE_SIZE }: BrowseQuery,
): BrowseResult<T> {
  const words = search.trim().toLowerCase();
  const searched = sortTemplates(templates.filter((template) => matches(template, words)));
  const items = category ? searched.filter((template) => template.category === category) : searched;
  const size = pageSize > 0 ? Math.floor(pageSize) : Math.max(1, items.length);
  const pageCount = Math.max(1, Math.ceil(items.length / size));
  const shown = Math.min(Math.max(1, Math.floor(page) || 1), pageCount);
  const present = new Set(templates.map((template) => template.category));
  return {
    items: items.slice((shown - 1) * size, shown * size),
    total: items.length,
    page: shown,
    pageCount,
    pageSize: size,
    categories: TEMPLATE_CATEGORIES.filter((name) => present.has(name)).map((name) => ({
      category: name,
      count: searched.filter((template) => template.category === name).length,
    })),
  };
}

/** The page's URL query, read leniently: a value it does not know is its default. */
export function parseBrowseQuery(
  params: Record<string, string | string[] | undefined>,
): BrowseUrlQuery {
  const first = (key: string) => [params[key] ?? []].flat()[0] ?? "";
  const category = first("category");
  const page = Number(first("page"));
  const size = Number(first("size"));
  return {
    search: first("q").trim().slice(0, MAX_BROWSE_SEARCH),
    category: isTemplateCategory(category) ? category : null,
    page: Number.isInteger(page) && page > 0 ? page : 1,
    pageSize: BROWSE_PAGE_SIZES.includes(size) ? size : BROWSE_PAGE_SIZE,
  };
}

/** The URL query of a browse query: only what differs from the default, in a fixed order. */
export function browseSearchParams({ search, category, page, pageSize }: BrowseUrlQuery): string {
  const params = new URLSearchParams();
  if (search.trim()) params.set("q", search.trim());
  if (category) params.set("category", category);
  if (page > 1) params.set("page", String(page));
  if (pageSize !== BROWSE_PAGE_SIZE) params.set("size", String(pageSize));
  return params.toString();
}

/**
 * The URL query after a person typed `typed` in the search field of the page at `current` (its
 * `location.search`), or null when the URL already holds that search. It keeps the category, the
 * page size and every other parameter (the open preview), and goes to the first page. It reads
 * the URL as it is when the search is sent, so a click on a chip or a page in the meantime stays.
 */
export function searchedUrlQuery(current: string, typed: string): string | null {
  const params = new URLSearchParams(current);
  const query = parseBrowseQuery(Object.fromEntries(params));
  const search = typed.trim().slice(0, MAX_BROWSE_SEARCH);
  if (search === query.search) return null;
  const next = new URLSearchParams(browseSearchParams({ ...query, search, page: 1 }));
  for (const [key, value] of params) if (!BROWSE_KEYS.includes(key)) next.append(key, value);
  return next.toString();
}

function isTemplateCategory(value: unknown): value is TemplateCategory {
  return TEMPLATE_CATEGORIES.includes(value as TemplateCategory);
}

function matches(template: BrowsableTemplate, words: string): boolean {
  if (!words) return true;
  return [
    template.name,
    template.description,
    ...template.tags,
    ...template.widgets.map(({ title }) => title),
  ].some((text) => text.toLowerCase().includes(words));
}

function sortTemplates<T extends BrowsableTemplate>(templates: readonly T[]): T[] {
  return [...templates].sort(
    (a, b) =>
      Number(b.isDefault) - Number(a.isDefault) ||
      a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
      a.name.localeCompare(b.name, "en"),
  );
}
