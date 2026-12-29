import type { SampleService } from "../types";
import { services as ai } from "./ai";
import { services as bing } from "./bing";
import { services as crawler } from "./crawler";
import { services as dataforseo } from "./dataforseo";
import { services as feeds } from "./feeds";
import { services as google } from "./google";
import { services as misc } from "./misc";
import { services as osm } from "./osm";
import { services as googleTiles } from "./google-tiles";
import { services as localSites } from "./dataforseo/local-sites";
import { services as web } from "./web";

/** Every made-up service, in order: the first one that matches a host answers. web is last, because it answers for whole websites. */
export const services: SampleService[] = [...crawler, ...google, ...bing, ...dataforseo, ...osm, ...googleTiles, ...ai, ...feeds, ...misc, ...localSites, ...web];
