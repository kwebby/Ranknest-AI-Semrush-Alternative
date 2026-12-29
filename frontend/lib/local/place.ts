/**
 * DataForSEO's place items → Place. One reader for all three shapes, because they share their fields:
 * `maps_search` (serp/google/maps), `business_listing` (business_data/business_listings/search) and
 * `google_business_info` (business_data/google/my_business_info). Client-safe.
 */

import type { Place } from "./types";

type Item = Record<string, unknown>;

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const number = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);
const record = (v: unknown): Item => (v && typeof v === "object" && !Array.isArray(v) ? (v as Item) : {});

/** The host of an address, without "www.", or null. */
export function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, "").toLowerCase() || null;
  } catch {
    return null;
  }
}

/** A place from any of the three item shapes, or null when it has no cid (it can't be matched without one). */
export function placeOf(raw: unknown): Place | null {
  const item = record(raw);
  const cid = text(item.cid) ?? (typeof item.cid === "number" ? String(item.cid) : null);
  const name = text(item.title) ?? text(item.original_title);
  if (!cid || !name) return null;
  const info = record(item.address_info);
  const rating = record(item.rating);
  const hours = record(record(item.work_time).work_hours ?? item.work_hours);
  const status = text(hours.current_status);
  const url = text(item.url);
  const extra = Array.isArray(item.additional_categories) ? item.additional_categories.map(text).filter((c): c is string => !!c) : [];
  const category = text(item.category);
  return {
    cid,
    placeId: text(item.place_id),
    name,
    category,
    categories: [...new Set([category, ...extra].filter((c): c is string => !!c))],
    address: text(item.address) ?? text(info.address),
    city: text(info.city),
    region: text(info.region),
    countryCode: text(info.country_code),
    lat: number(item.latitude),
    lng: number(item.longitude),
    rating: number(rating.value),
    reviews: number(rating.votes_count),
    phone: text(item.phone),
    url,
    domain: text(item.domain)?.replace(/^www\./, "").toLowerCase() ?? hostOf(url),
    claimed: typeof item.is_claimed === "boolean" ? item.is_claimed : null,
    photos: number(item.total_photos),
    priceLevel: text(item.price_level),
    openNow: status === "open" ? "Open now" : status === "close" || status === "closed" ? "Closed now" : status === "temporarily_closed" ? "Temporarily closed" : null,
  };
}

/** Kilometres between two points (haversine). */
export function kmBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
