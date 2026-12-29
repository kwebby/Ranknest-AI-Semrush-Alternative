/**
 * The app services AI chat's flow_images calls — spread into the one services() table
 * (../services.ts) so tests stub them with setToolServiceOverrides like every other service. Each is
 * the very function AI Flow's "Create image" card reaches through POST /api/flow/image, in-process.
 *
 * What it also calls and other families already spread (listImageModels, patchFlowNode, recordFlow,
 * the docs family's flow lookups) is not repeated here.
 *
 * Server-only.
 */

import { createPostImage, imageBrands } from "@/lib/flow/postImage";
import { dropUnusedPostImage } from "@/lib/flow/postImageNode";

export const FLOWIMAGES_SERVICES = {
  // one post's image: the model call, the fit to the platform's size, the file and its Library copy
  createPostImage: (...args: Parameters<typeof createPostImage>) => createPostImage(...args),
  // the brands a post image can wear (ready Brand Voices, the Report branding kit, none)
  imageBrands,
  // a replaced post image's file, deleted once nothing in the database refers to it
  dropUnusedPostImage,
};
