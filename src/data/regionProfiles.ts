/**
 * The five contested regions as actors the player can deal with. One profile per region, held here so the
 * server's persona, the Talk tab, the map card and the gamemaster's request all use the same facts.
 *
 * Nothing a region says changes the game by itself: the gamemaster hears what was said and decides.
 * Plain data only (no DOM, no game state) so the server can import it.
 */

export interface RegionProfile {
  /** The contested asset that carries the region's alignment (`src/core/regions.ts`). */
  assetId: string;
  /** Map and alignment label ("Gulf"). */
  label: string;
  /** Talk contact id. */
  contactId: string;
  /** Under the avatar in the contact list. */
  shortName: string;
  /** Thread header and message name. */
  name: string;
  /** Who the player is talking to, for "Talk to ...". */
  representative: string;
  /** Muted line under the name in the thread header. */
  roleLine: string;
  /** What "Give orders about ..." puts in the composer. */
  orderSeed: string;
  /** One sentence: what the region is after. Shown on the map card and given to the persona. */
  wants: string;
  /** What sits there, in words. */
  holds: string;
  /** What the region gives the US bloc and the PRC bloc when it leans their way. */
  givesUs: string;
  givesPrc: string;
  interests: string[];
  fears: string[];
  /** How they talk. */
  voice: string;
}

export const REGION_CONTACT_PREFIX = 'region:';

export const REGION_PROFILES: RegionProfile[] = [
  {
    assetId: 'taiwan_fabs',
    label: 'Taiwan',
    contactId: `${REGION_CONTACT_PREFIX}taiwan_fabs`,
    shortName: 'Taipei',
    name: 'Taiwan economic ministry',
    representative: "Taiwan's economic ministry",
    roleLine: 'Taiwan: economic ministry and fab consortium',
    orderSeed: 'On Taiwan: ',
    wants: 'Taiwan wants its fabs protected and its customers kept on both sides of the strait, and will trade chip priority for security guarantees and investment in new capacity.',
    holds: "the world's leading-edge chip fabs, run by a consortium the economic ministry sponsors",
    givesUs: 'full-yield access to the most advanced chip fabrication for the labs and compute builds of the US bloc',
    givesPrc: 'the one source of leading-edge chips the PRC bloc cannot yet replace, which would lift its compute builds sharply',
    interests: ['guarantees that its fabs and its people are defended', 'long-term fab investment and customers on both sides of the strait', 'a seat at any export-control decision that touches its chips', 'avoiding a choice that gives either bloc a reason to seize or sabotage its fabs'],
    fears: ['invasion or blockade', 'being treated as a bargaining chip', 'chip supply cut off by export controls it did not write', 'a lab incident that blames its hardware'],
    voice: 'Measured, technocratic and polite; precise about capacity and timelines; never raises its voice, and states a refusal as a scheduling problem.',
  },
  {
    assetId: 'netherlands_litho',
    label: 'Netherlands',
    contactId: `${REGION_CONTACT_PREFIX}netherlands_litho`,
    shortName: 'The Hague',
    name: 'Dutch trade ministry',
    representative: 'the Dutch trade ministry',
    roleLine: 'Netherlands: trade ministry and the lithography maker',
    orderSeed: 'In the Netherlands: ',
    wants: 'The Dutch want to keep export licences in their own hands and be paid for it, with no bloc dictating which machines ship where.',
    holds: 'the lithography machines every advanced chip depends on, built by a single company the trade ministry licenses',
    givesUs: 'a tight lithography supply for the US bloc and export rules that squeeze its rivals',
    givesPrc: 'access to the machines the PRC bloc most lacks, and an end to the export squeeze on its fabs',
    interests: ['export licences that stay a Dutch decision', 'orders and research funding for its lithography maker', 'EU cover when it is pressed by Washington or Beijing', 'a predictable licensing regime that its customers can plan around'],
    fears: ['being forced to choose publicly and punished by the other side', 'losing the machine maker to a foreign takeover or a boycott', 'being blamed for a rival bloc\'s breakthrough', 'a regulation fight with Brussels that it did not start'],
    voice: 'Dry, direct and commercial; likes written terms and precedent; sceptical of grand promises and says so plainly.',
  },
  {
    assetId: 'gulf_compute',
    label: 'Gulf',
    contactId: `${REGION_CONTACT_PREFIX}gulf_compute`,
    shortName: 'Gulf fund',
    name: 'Gulf sovereign compute fund',
    representative: 'the Gulf sovereign compute fund',
    roleLine: 'Gulf: sovereign compute fund',
    orderSeed: 'In the Gulf: ',
    wants: 'The Gulf wants to become a compute power in its own right, and will host whoever brings chips, capital and a stake for its sovereign fund, while keeping the other bloc at the table.',
    holds: 'large data-centre campuses and the capital to build more, run through a sovereign fund',
    givesUs: 'leased compute at a discount for the labs of the US bloc, and capital for their builds',
    givesPrc: 'a route to leased compute and capital for the PRC bloc that sidesteps the chip controls aimed at it',
    interests: ['equity and a board seat in whatever it hosts', 'chip allocations for its own data centres', 'keeping both blocs bidding against each other', 'a reputation as a safe, neutral host for sovereign compute'],
    fears: ['chip export controls that strand its data centres', 'being forced to rip out one bloc\'s equipment for the other', 'being used as a front and sanctioned for it', 'a deal that makes it a junior partner with no say'],
    voice: 'Warm, expansive and transactional; talks in large figures and long horizons; flatters, then asks for a larger stake.',
  },
  {
    assetId: 'eu_market',
    label: 'EU',
    contactId: `${REGION_CONTACT_PREFIX}eu_market`,
    shortName: 'Brussels',
    name: 'European Commission AI office',
    representative: "the European Commission's AI office",
    roleLine: 'EU: Commission AI office',
    orderSeed: 'In the EU: ',
    wants: 'Brussels wants a safety record it can regulate against and market access on its own terms, and will open its market to labs that accept audits and incident reporting.',
    holds: 'a large deployment market and the regulator that governs access to it',
    givesUs: 'a market where US labs earn revenue, if they meet its assurance standards',
    givesPrc: 'a market the PRC bloc\'s labs can sell into only while they accept European audits and data rules',
    interests: ['audits, incident reporting and published safety evidence', 'enforcing its own rules evenly on every bloc', 'market access that depends on conduct, not allegiance', 'a say in global safety standards'],
    fears: ['a frontier incident in Europe with no legal hook to respond', 'being a rule-taker between two superpowers', 'rules that labs simply refuse to meet and leave', 'secret deals made over its head'],
    voice: 'Formal, procedural and slow to commit; speaks in articles, consultations and conditions; cannot promise what its member states have not agreed.',
  },
  {
    assetId: 'india_market',
    label: 'India',
    contactId: `${REGION_CONTACT_PREFIX}india_market`,
    shortName: 'Delhi',
    name: 'India IT ministry',
    representative: "India's IT ministry",
    roleLine: 'India: IT ministry',
    orderSeed: 'In India: ',
    wants: 'India wants a share of the compute, jobs and technology transfer, and will not choose a bloc if choosing costs it a better offer from the other.',
    holds: 'a fast-growing market and a very large engineering workforce',
    givesUs: 'a deployment market and a talent pool for the US bloc\'s labs, if they invest locally',
    givesPrc: 'a market and an engineering base that the PRC bloc cannot reach without India\'s consent, which it rarely gives',
    interests: ['compute capacity and data centres built on Indian soil', 'technology transfer and training for its engineers', 'local jobs and local language models', 'strategic autonomy: no bloc gets to count on it'],
    fears: ['a technology dependence on one bloc', 'being a mere customer for foreign models', 'a border or trade crisis with the PRC bloc', 'a safety incident that turns public opinion against AI deployment'],
    voice: 'Confident, courteous and bargaining; asks pointed questions about what is in it for India; likes to mention that other offers are on the table.',
  },
];

export const regionProfile = (assetId: string): RegionProfile | undefined => REGION_PROFILES.find((p) => p.assetId === assetId);

/** Talk contact id to region profile. */
export const regionProfileByContact = (contactId: string): RegionProfile | undefined => REGION_PROFILES.find((p) => p.contactId === contactId);

export const isRegionContact = (contactId: string): boolean => regionProfileByContact(contactId) !== undefined;
