/**
 * GET /api/kb/properties → every property that has something indexed, with counts.
 *
 * Reads the index itself rather than GSC, so properties that were synced and later
 * disconnected still show up and can be cleared.
 */

import { NextResponse } from "next/server";
import { isNotSiteKb } from "@/lib/kb/property";
import { listKbProperties } from "@/lib/kb/store";
import { dbReady } from "@/lib/db/pg";
import { embeddingsConfigured } from "@/lib/ai/embeddings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const [db, embeddings, properties] = await Promise.all([
    dbReady(),
    embeddingsConfigured(),
    listKbProperties(),
  ]);
  // "brain" / "brain:<scope>" hold each Brain's run summaries for chat retrieval and "x:@handle"
  // an X Master profile's index (managed in X Master) — namespaces, not websites.
  return NextResponse.json({
    // An embeddings key is optional: without one the knowledge base is keyword search only.
    configured: db,
    semantic: embeddings,
    properties: properties.filter((p) => !isNotSiteKb(p.property)),
  });
}
