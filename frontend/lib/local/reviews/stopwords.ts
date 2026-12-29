/**
 * Words a review topic can't be made of. STOP words never appear in a phrase. NOT_ALONE words are what nearly every
 * review says ("great", "recommend", "time"): they never make a topic on their own, but can sit in one ("great
 * staff", "wait time", "new patient"). English only: reviews in other languages give rougher topics. Client-safe.
 */

const words = (s: string): Set<string> => new Set(s.split(/\s+/).filter(Boolean));

export const STOP = words(`
  a about above after again against ago all almost along already also although always am among an and another any anyone anything
  are aren't around as at away be because been before being below between both but by came can can't cannot come comes could
  couldn't did didn't do does doesn't doing don't done down during each either else enough etc even ever every everyone everything
  few for from further get gets getting give given gives go goes going gone got gotten had hadn't has hasn't have haven't having
  he he'd he'll he's her here here's hers herself him himself his how how's however i i'd i'll i'm i've if in into is isn't it it's
  its itself just keep kept know knew let let's like made make makes making many may maybe me might more most much must mustn't
  my myself need needed needs no nor not nothing now of off often oh ok okay on once one only or other others our ours
  ourselves out over own per put quite rather re really said same say says see seem seemed seems seen several shall shan't she she'd
  she'll she's should shouldn't since so some someone something sometimes soon still such sure take taken takes tell than that that's
  the their theirs them themselves then there there's these they they'd they'll they're they've thing things think this those though
  thought through thus till to today told too took toward towards under until up upon us use used very via was wasn't way
  we we'd we'll we're we've well went were weren't what what's whatever when when's where where's whether which while who who's whom
  whose why why's will with within without won't would wouldn't yes yet you you'd you'll you're you've your yours yourself yourselves
  im ive dont didnt doesnt wasnt isnt cant wont couldnt wouldnt shouldnt theyre youre thats lot lots bit
  definitely absolutely truly totally completely extremely super pretty especially actually literally honestly overall
  anywhere everywhere somewhere nowhere else anybody somebody nobody felt feel feels feeling expected whole past sort gave give gives
`);

export const NOT_ALONE = words(`
  great good best better amazing awesome excellent fantastic wonderful perfect nice lovely love loved loves happy glad pleased
  recommend recommended recommending highly outstanding superb incredible exceptional fabulous brilliant terrific top
  bad worst worse terrible horrible awful poor disappointing disappointed experience experiences place thank thanks
  five stars star review reviews ever time times day days new first back last year years always never
  dr mr mrs ms avoid save trouble friends friend zero minutes hours weeks higher lower thing people right found glad
`);
