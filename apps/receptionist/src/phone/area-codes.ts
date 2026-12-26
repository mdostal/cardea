// The area codes of the United States and Canada: which state or province each serves, and roughly where it lies.
// It names the state of a number, and orders the places Cardea ASKS a phone company about: whether a place has
// numbers is always the company's own answer. Codes in service on 25 December 2026 from the numbering plan's
// administrator (https://reports.nanpa.com/public/npa_report.csv). Each position is the average of the code's towns
// (GeoNames, CC BY 4.0, by way of https://github.com/ravisorg/Area-Code-Geolocation-Database), and a code added on
// top of an older one has the position of that one.

/** `code,latitude,longitude` by state or province. */
const PLACES: Readonly<Record<string, readonly [country: 'US' | 'CA', name: string, codes: string]>> = {
  AL: [
    'US',
    'Alabama',
    '205,33.4,-86.9 251,30.7,-88.1 256,34.4,-86.6 334,32.2,-85.9 483,32.2,-85.9 659,33.4,-86.9 938,34.4,-86.6',
  ],
  AK: ['US', 'Alaska', '907,60.3,-141.1'],
  AS: ['US', 'American Samoa', '684,-14.3,-170.7'],
  AZ: ['US', 'Arizona', '480,33.4,-111.8 520,32.1,-111 602,33.4,-112.1 623,33.6,-112.3 928,34.3,-113.6'],
  AR: ['US', 'Arkansas', '327,34.7,-91.7 479,35.8,-94 501,34.8,-92.4 870,34.7,-91.7'],
  CA: [
    'US',
    'California',
    '209,37.6,-121 213,34.1,-118.2 279,38.5,-121.4 310,33.9,-118.4 323,34,-118.2 341,37.4,-121.8 350,37.6,-121 357,36.5,-119.5 369,38.5,-122.5 408,37.3,-121.9 415,37.9,-122.5 424,33.9,-118.4 442,33.7,-116.8 510,37.4,-121.8 530,39.3,-121.6 559,36.5,-119.5 562,33.9,-118.1 619,32.7,-117 626,34.1,-118 628,37.9,-122.5 650,37.5,-122.3 657,33.8,-117.9 661,35.1,-118.8 669,37.3,-121.9 707,38.5,-122.5 714,33.8,-117.9 738,34,-118.2 747,34.2,-118.4 760,33.7,-116.8 805,34.6,-119.7 818,34.2,-118.4 820,34.6,-119.7 831,36.8,-121.8 837,39.3,-121.6 840,34.1,-117.5 858,33,-117 909,34.1,-117.5 916,38.5,-121.4 925,37.9,-121.9 949,33.6,-117.7 951,33.8,-117.3',
  ],
  CO: ['US', 'Colorado', '303,39.8,-105 719,38.6,-104.8 720,39.8,-105 748,40.1,-105.9 970,40.1,-105.9 983,39.8,-105'],
  CT: ['US', 'Connecticut', '203,41.3,-73.1 475,41.3,-73.1 860,41.7,-72.6 959,41.7,-72.6'],
  DE: ['US', 'Delaware', '302,39.5,-75.6'],
  DC: ['US', 'District of Columbia', '202,38.9,-77 771,38.9,-77'],
  FL: [
    'US',
    'Florida',
    '239,26.5,-81.8 305,25.7,-80.4 321,28.4,-81.2 324,30.3,-81.6 352,28.4,-81.8 386,29.2,-81.1 407,28.4,-81.3 448,30.4,-86.6 561,26.6,-80.1 645,25.7,-80.4 656,28,-82.4 689,28.4,-81.2 727,28,-82.7 728,26.6,-80.1 754,26.1,-80.2 772,27.4,-80.3 786,25.7,-80.4 813,28,-82.4 850,30.4,-86.6 863,28,-81.8 904,30.3,-81.6 941,27.2,-82.3 954,26.1,-80.2',
  ],
  GA: [
    'US',
    'Georgia',
    '229,31.2,-83.7 404,33.7,-84.4 470,33.8,-84.4 478,32.7,-83.6 678,33.8,-84.4 706,33.6,-83.9 762,33.6,-83.9 770,33.8,-84.4 912,32.1,-81.5 943,33.8,-84.4',
  ],
  GU: ['US', 'Guam', '671,13.4,144.8'],
  HI: ['US', 'Hawaii', '808,21,-157.2'],
  ID: ['US', 'Idaho', '208,44.4,-115.6 986,44.4,-115.6'],
  IL: [
    'US',
    'Illinois',
    '217,39.9,-88.9 224,42.1,-87.9 309,40.9,-89.9 312,41.9,-88.2 331,41.9,-88.1 447,39.9,-88.9 464,41.7,-87.7 618,38.6,-89.9 630,41.9,-88.1 708,41.7,-87.7 730,38.6,-89.9 773,41.9,-88.2 779,42.1,-88.6 815,42.1,-88.6 847,42.1,-87.9 861,40.9,-89.9 872,41.9,-88.2',
  ],
  IN: [
    'US',
    'Indiana',
    '219,41.6,-87.3 260,41.1,-85.1 317,39.9,-86.1 463,39.9,-86.1 574,41.7,-86.1 765,40.3,-85.9 812,38.7,-86.4 930,38.7,-86.4',
  ],
  IA: ['US', 'Iowa', '319,41.9,-91.8 515,41.8,-93.8 563,41.8,-90.6 641,42.1,-92.8 712,41.9,-96.1'],
  KS: ['US', 'Kansas', '316,37.7,-97.3 620,38,-98.8 785,39,-96.9 913,39,-94.7'],
  KY: ['US', 'Kentucky', '270,37.4,-87 364,37.4,-87 502,38.2,-85.3 606,38.5,-82.6 859,38.5,-84.5'],
  LA: ['US', 'Louisiana', '225,30.5,-91.2 318,32.3,-92.9 337,30.2,-92.5 457,32.3,-92.9 504,29.9,-90.1 985,30,-90.3'],
  ME: ['US', 'Maine', '207,44,-70'],
  MD: ['US', 'Maryland', '227,39,-77.1 240,39,-77.1 301,39,-77.1 410,39.2,-76.6 443,39.2,-76.6 667,39.2,-76.6'],
  MA: [
    'US',
    'Massachusetts',
    '339,42.4,-71.1 351,42.6,-71.2 413,42.2,-72.7 508,42,-71.2 617,42.3,-71.1 774,42,-71.2 781,42.4,-71.1 857,42.3,-71.1 978,42.6,-71.2',
  ],
  MI: [
    'US',
    'Michigan',
    '231,43,-85.2 248,42.5,-83.3 269,42.3,-85.4 313,42.3,-83.2 517,42.5,-84.1 586,42.5,-83 616,42.9,-85.7 679,42.3,-83.2 734,42.3,-83.4 810,43,-83.2 906,46.4,-87.6 947,42.5,-83.3 989,43.5,-84.2',
  ],
  MN: [
    'US',
    'Minnesota',
    '218,46.3,-94.1 320,45.6,-94.2 507,44,-92.9 612,45,-93.3 651,44.9,-93.1 763,45.1,-93.4 924,44,-92.9 952,44.8,-93.4',
  ],
  MS: ['US', 'Mississippi', '228,30.4,-88.8 471,34.1,-89.6 601,32.2,-90 662,34.1,-89.6 769,32.2,-90'],
  MO: [
    'US',
    'Missouri',
    '235,38.3,-91.3 314,38.6,-90.3 417,37.1,-93.9 557,38.6,-90.3 573,38.3,-91.3 636,38.7,-90.6 660,38.7,-93.2 816,39.1,-94.5 975,39.1,-94.5',
  ],
  MT: ['US', 'Montana', '406,46.4,-111.6'],
  NE: ['US', 'Nebraska', '308,40.9,-99.4 402,41.2,-96.9 531,41.2,-96.9'],
  NV: ['US', 'Nevada', '702,36.1,-115.1 725,36.1,-115.1 775,38.6,-118.8'],
  NH: ['US', 'New Hampshire', '603,43,-71.3'],
  NJ: [
    'US',
    'New Jersey',
    '201,40.8,-74 551,40.8,-74 609,40,-74.7 640,40,-74.7 732,40.4,-74.3 848,40.4,-74.3 856,39.7,-75.1 862,40.8,-74.2 908,40.7,-74.3 973,40.8,-74.2',
  ],
  NM: ['US', 'New Mexico', '505,35.5,-107.1 575,33,-104.6'],
  NY: [
    'US',
    'New York',
    '212,40.7,-74 315,43.3,-75.9 329,41.5,-74.1 332,40.7,-74 347,40.7,-74 363,40.7,-73.6 465,40.7,-74 516,40.7,-73.6 518,42.8,-73.8 585,43.2,-77.6 607,42.2,-76.4 624,42.9,-78.9 631,40.8,-73.2 646,40.7,-74 680,43.3,-75.9 716,42.9,-78.9 718,40.7,-74 838,42.8,-73.8 845,41.5,-74.1 914,41,-73.8 917,40.7,-74 929,40.7,-74 934,40.8,-73.2',
  ],
  NC: [
    'US',
    'North Carolina',
    '252,35.4,-77.4 336,36,-79.9 472,34.8,-78.5 704,35.4,-80.7 743,36,-79.9 828,35.7,-81.9 910,34.8,-78.5 919,35.7,-78.8 980,35.4,-80.7 984,35.7,-78.8',
  ],
  ND: ['US', 'North Dakota', '701,47.5,-99'],
  MP: ['US', 'Northern Mariana Islands', '670,15.2,145.7'],
  OH: [
    'US',
    'Ohio',
    '216,41.5,-81.6 220,39.7,-82.7 234,41.1,-81.3 283,39.3,-84.5 326,39.9,-84.1 330,41.1,-81.3 380,40,-83 419,41.1,-83.2 436,41.5,-81.7 440,41.5,-81.7 513,39.3,-84.5 567,41.1,-83.2 614,40,-83 740,39.7,-82.7 937,39.9,-84.1',
  ],
  OK: ['US', 'Oklahoma', '405,35.5,-97.4 539,36.2,-95.8 572,35.5,-97.4 580,35.2,-98 918,36.2,-95.8'],
  OR: ['US', 'Oregon', '458,43.8,-123.2 503,45.3,-122.8 541,43.8,-123.2 971,45.3,-122.8'],
  PA: [
    'US',
    'Pennsylvania',
    '215,40.1,-75 223,40.2,-76.6 267,40.1,-75 272,41.2,-76.1 412,40.4,-79.9 445,40.1,-75 484,40.3,-75.5 570,41.2,-76.1 582,40.9,-78.8 610,40.3,-75.5 717,40.2,-76.6 724,40.6,-80 814,40.9,-78.8 835,40.3,-75.5 878,40.5,-80',
  ],
  PR: ['US', 'Puerto Rico', '787,18.2,-66.4 939,18.2,-66.4'],
  RI: ['US', 'Rhode Island', '401,41.8,-71.4'],
  SC: [
    'US',
    'South Carolina',
    '803,34.1,-81.1 821,34.7,-82.3 839,34.1,-81.1 843,33.1,-79.9 854,33.1,-79.9 864,34.7,-82.3',
  ],
  SD: ['US', 'South Dakota', '605,44.5,-99.2'],
  TN: [
    'US',
    'Tennessee',
    '423,35.8,-83.7 615,36.1,-86.6 629,36.1,-86.6 729,35.8,-83.7 731,35.6,-88.8 865,35.9,-84.1 901,35.1,-89.8 931,36.1,-86.6',
  ],
  TX: [
    'US',
    'Texas',
    '210,29.4,-98.5 214,32.9,-96.8 254,31.2,-97.6 281,29.7,-95.3 325,32,-100.1 346,29.7,-95.3 361,28,-97.4 409,29.7,-94.4 430,33,-95.5 432,32,-102 469,32.9,-96.8 512,30.4,-97.8 621,29.7,-95.3 682,32.8,-97.2 713,29.7,-95.3 726,29.4,-98.5 737,30.4,-97.8 806,34.3,-101.8 817,32.8,-97.2 830,29.5,-99.3 832,29.7,-95.3 903,33,-95.5 915,31.7,-106.4 936,31,-95.1 940,33.4,-97.5 945,32.9,-96.8 956,26.3,-98.1 972,32.9,-96.8 979,30.1,-96',
  ],
  VI: ['US', 'U.S. Virgin Islands', '340,18.3,-64.9'],
  UT: ['US', 'Utah', '385,40.7,-111.9 435,39.3,-112.7 801,40.7,-111.9'],
  VT: ['US', 'Vermont', '802,44.4,-72.9'],
  VA: [
    'US',
    'Virginia',
    '276,37.6,-77.5 434,37.3,-79 540,37.8,-79.5 571,38.8,-77.3 686,37.5,-77.4 703,38.8,-77.3 757,36.9,-76.3 804,37.5,-77.4 826,37.8,-79.5 948,36.9,-76.3',
  ],
  WA: [
    'US',
    'Washington',
    '206,47.6,-122.3 253,47.2,-122.4 360,47.4,-122.6 425,47.7,-121.9 509,46.8,-118.7 564,47.5,-122.5',
  ],
  WV: ['US', 'West Virginia', '304,39.4,-81.2 681,39.4,-81.2'],
  WI: [
    'US',
    'Wisconsin',
    '262,43,-88 274,43.9,-88.3 353,43,-89.6 414,42.9,-88 534,45.3,-90.7 608,43,-89.6 715,45.3,-90.7 920,43.9,-88.3',
  ],
  WY: ['US', 'Wyoming', '307,42.4,-105.6'],
  AB: ['CA', 'Alberta', '368,52.7,-113.7 403,51.2,-113.6 587,52.7,-113.7 780,53.9,-113.9 825,53.5,-113.3'],
  BC: [
    'CA',
    'British Columbia',
    '236,50.4,-121.5 250,50.8,-121.8 257,50.4,-122.1 604,49.3,-123 672,50.4,-122.1 778,50.3,-122.2',
  ],
  MB: ['CA', 'Manitoba', '204,51.2,-98.7 431,51.2,-98.7 584,51.2,-98.7'],
  NB: ['CA', 'New Brunswick', '428,46.6,-66.1 506,46.6,-66.1'],
  NL: ['CA', 'Newfoundland and Labrador', '709,48.9,-56 879,48.9,-56'],
  NT: ['CA', 'Northwest Territories', '867,62.3,-106'],
  NS: ['CA', 'Nova Scotia', '782,45.1,-63.9 902,45.4,-63.2'],
  NU: ['CA', 'Nunavut', '867,62.3,-106'],
  ON: [
    'CA',
    'Ontario',
    '226,43.2,-81.2 249,46,-80 289,43.6,-79.3 343,45,-76.1 365,43.6,-79.3 382,43.2,-81.2 416,43.5,-79.7 437,43.7,-79.4 519,43.2,-81.1 548,43.2,-81.2 613,44.9,-76.4 647,43.7,-79.4 683,45.9,-80.2 705,45.7,-80.3 742,43.6,-79.3 753,44.9,-76.3 807,47.5,-88.8 905,43.6,-79.3 942,43.6,-79.6',
  ],
  PE: ['CA', 'Prince Edward Island', '782,45.1,-63.9 902,45.4,-63.2'],
  QC: [
    'CA',
    'Quebec',
    '263,45.9,-73.6 354,45.8,-73.2 367,47.2,-71.4 418,47.2,-71.4 438,45.6,-73.9 450,45.8,-73.2 468,46.4,-73.7 514,46.1,-73.4 579,45.8,-73.3 581,47.3,-71.4 819,46.3,-73.5 873,46.5,-74.1',
  ],
  SK: ['CA', 'Saskatchewan', '306,51.4,-105.7 474,51.5,-105.8 639,51.6,-106'],
  YT: ['CA', 'Yukon', '867,62.3,-106'],
};

interface AreaCode {
  country: 'US' | 'CA';
  /** Every state or province it serves; three of Canada's codes serve more than one. */
  regions: string[];
  at: readonly [latitude: number, longitude: number];
}

const CODES = new Map<string, AreaCode>();
for (const [region, [country, , codes]] of Object.entries(PLACES)) {
  for (const entry of codes.split(' ')) {
    const [code = '', latitude, longitude] = entry.split(',');
    const known = CODES.get(code);
    if (known === undefined) CODES.set(code, { country, regions: [region], at: [Number(latitude), Number(longitude)] });
    else known.regions.push(region);
  }
}

/** Whether numbers of `country` have a three-digit area code that names a state or province. */
export const hasAreaCodes = (country: string): country is 'US' | 'CA' => country === 'US' || country === 'CA';

/** The two-letter code of a state or province given as a code or a name, or undefined. */
export function regionCode(country: string, text: string): string | undefined {
  const wanted = text.trim().toLowerCase();
  return Object.entries(PLACES).find(
    ([code, [of, name]]) => of === country && (code.toLowerCase() === wanted || name.toLowerCase() === wanted),
  )?.[0];
}

/** Every state and province name and code, longest first, for finding one in a line of text. */
export const REGION_WORDS: readonly string[] = Object.entries(PLACES)
  .flatMap(([code, [, name]]) => [name, code])
  .sort((a, b) => b.length - a.length);

export const areaCodesOf = (region: string): string[] =>
  (PLACES[region]?.[2] ?? '').split(' ').flatMap((entry) => entry.split(',')[0] || []);

export const areaCodeInfo = (code: string): Readonly<AreaCode> | undefined => CODES.get(code);

/** The area code of a number in the United States or Canada, or undefined. */
export function areaCodeOf(e164: string): string | undefined {
  const code = /^\+1(\d{3})\d{7}$/.exec(e164)?.[1];
  return code !== undefined && CODES.has(code) ? code : undefined;
}

/** The state or province of a number, when its area code serves exactly one. */
export function regionOfNumber(e164: string): string | undefined {
  const regions = CODES.get(areaCodeOf(e164) ?? '')?.regions;
  return regions?.length === 1 ? regions[0] : undefined;
}

/** How far apart two area codes lie, in kilometres; infinite when one is not known. */
export function apart(a: string, b: string): number {
  const [from, to] = [CODES.get(a)?.at, CODES.get(b)?.at];
  if (from === undefined || to === undefined) return Number.POSITIVE_INFINITY;
  const rad = Math.PI / 180;
  const x = (to[1] - from[1]) * rad * Math.cos(((from[0] + to[0]) / 2) * rad);
  return 6371 * Math.hypot(x, (to[0] - from[0]) * rad);
}

/** The other area codes of the same country, nearest first. */
export function nearestAreaCodes(code: string): string[] {
  const country = CODES.get(code)?.country;
  return [...CODES]
    .filter(([other, info]) => other !== code && info.country === country)
    .map(([other]) => other)
    .sort((a, b) => apart(code, a) - apart(code, b));
}
