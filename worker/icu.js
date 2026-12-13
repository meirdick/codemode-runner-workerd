// Rule 13.9: the Intl calls whose text in workerd differs from node 26.13
// (the reference, ICU 78.3, tz data 2026e). A call on this list ends the run
// with unsupported and the message Profile::MESSAGES['icuDiffers'].
// tests/Intl/IcuTest.php runs tests/Intl/programs.php and a sweep of every
// time zone on node and on workerd, and fails when a difference is not on
// this list.
//
// Checked on workerd 2026-12-09 (npm 1.20261209.1):
// - DateTimeFormat formatRange() and formatRangeToParts(): another space
//   around the dash.
// - Intl.supportedValuesOf("currency"): 159 codes, node has 162.
// - Intl.supportedValuesOf("collation"): 10 values, node has 12 (no "dict"
//   and no "phonetic").
// - 17 time zones give another local time in some spans from 1900 to 2100
//   (tz data): 16 Brazilian zones on 1965-03-31 and 1966-03-01, and
//   America/Havana from 2026-11-01 to 2027-03-14: timeZoneSpans.
// - 75 time zones give another name with timeZoneName (short, long,
//   shortGeneric or longGeneric; for example "Chile Summer Time" against
//   "GMT-03:00" for America/Coyhaique, or "São Paulo Time" against "Sao
//   Paulo Time"), monthly from 1900 to 2100: timeZoneNames. America/Havana
//   differs in names only inside its span.
// Every other DateTimeFormat, NumberFormat, PluralRules, RelativeTimeFormat,
// ListFormat, DisplayNames, Segmenter, DurationFormat and Collator option set
// of the programs gives the node text, and so does every other zone from
// 1900 to 2100 (the offset of each zone, found to the second).
export const ICU_DIFFERS = {
  // "Intl.<Constructor>.prototype.<method>": every call is unsupported.
  methods: [
    "Intl.DateTimeFormat.prototype.formatRange",
    "Intl.DateTimeFormat.prototype.formatRangeToParts",
  ],
  // Intl.supportedValuesOf(<key>) for these keys is unsupported.
  supportedValuesOf: ["currency", "collation"],
  // "<Constructor or locale method>": { always: true } | { anyOptions: true } | { options: [names] }
  options: {},
  // The spans [start, end) in ms where the local time of a zone differs
  // (tz data). A format of a DateTimeFormat or Date.prototype.toLocale*String()
  // in the zone (the name that ICU resolves it to) at an instant in a span is
  // unsupported. Found by a sweep of every zone, each offset change to the
  // second, on node and on workerd (tests/Intl/IcuTest.php).
  timeZoneSpans: {
    "America/Araguaina": [-150069600000, -149983200000, -121125600000, -121122000000],
    "America/Bahia": [-150069600000, -149983200000, -121125600000, -121122000000],
    "America/Belem": [-150069600000, -149983200000, -121125600000, -121122000000],
    "America/Boa_Vista": [-150066000000, -149979600000, -121122000000, -121118400000],
    "America/Campo_Grande": [-150066000000, -149979600000, -121122000000, -121118400000],
    "America/Cuiaba": [-150066000000, -149979600000, -121122000000, -121118400000],
    "America/Eirunepe": [-150062400000, -149976000000, -121118400000, -121114800000],
    "America/Fortaleza": [-150069600000, -149983200000, -121125600000, -121122000000],
    "America/Havana": [1793509200000, 1805000400000],
    "America/Maceio": [-150069600000, -149983200000, -121125600000, -121122000000],
    "America/Manaus": [-150066000000, -149979600000, -121122000000, -121118400000],
    "America/Noronha": [-150073200000, -149986800000, -121129200000, -121125600000],
    "America/Porto_Velho": [-150066000000, -149979600000, -121122000000, -121118400000],
    "America/Recife": [-150069600000, -149983200000, -121125600000, -121122000000],
    "America/Rio_Branco": [-150062400000, -149976000000, -121118400000, -121114800000],
    "America/Santarem": [-150066000000, -149979600000, -121122000000, -121118400000],
    "America/Sao_Paulo": [-150069600000, -149983200000, -121125600000, -121122000000],
  },
  // The window of the sweep: 1900-01-01 to 2101-01-01 (UTC). A span zone at
  // an instant outside it is unsupported too.
  timeZoneWindow: [-2208988800000, 4133980800000],
  // The same calls with a timeZoneName option in one of these zones are
  // unsupported.
  timeZoneNames: [
    "Africa/El_Aaiun", "America/Araguaina", "America/Argentina/Rio_Gallegos", "America/Argentina/Tucuman",
    "America/Bahia_Banderas", "America/Belem", "America/Cancun", "America/Coral_Harbour", "America/Cordoba",
    "America/Coyhaique", "America/Cuiaba", "America/Eirunepe", "America/Godthab", "America/Indiana/Knox",
    "America/Indiana/Marengo", "America/Indiana/Petersburg", "America/Indiana/Tell_City",
    "America/Indiana/Vevay", "America/Indiana/Vincennes", "America/Indiana/Winamac",
    "America/Kentucky/Monticello", "America/Maceio", "America/Mazatlan", "America/Merida", "America/Noronha",
    "America/North_Dakota/Beulah", "America/North_Dakota/Center", "America/North_Dakota/New_Salem",
    "America/Punta_Arenas", "America/Santarem", "America/Sao_Paulo", "America/Scoresbysund", "America/St_Johns",
    "Antarctica/Casey", "Antarctica/DumontDUrville", "Antarctica/Macquarie", "Antarctica/Mawson",
    "Antarctica/McMurdo", "Antarctica/Palmer", "Antarctica/Rothera", "Antarctica/Syowa", "Antarctica/Troll",
    "Antarctica/Vostok", "Asia/Almaty", "Asia/Aqtau", "Asia/Aqtobe", "Asia/Colombo", "Asia/Hong_Kong",
    "Asia/Hovd", "Asia/Macau", "Asia/Qostanay", "Asia/Qyzylorda", "Asia/Urumqi", "Atlantic/Canary",
    "Atlantic/Stanley", "Australia/Lord_Howe", "Europe/Busingen", "Europe/Dublin", "Europe/Guernsey",
    "Europe/Isle_of_Man", "Europe/Jersey", "Europe/Kiev", "Europe/London", "Pacific/Chatham", "Pacific/Easter",
    "Pacific/Enderbury", "Pacific/Galapagos", "Pacific/Guam", "Pacific/Kwajalein", "Pacific/Marquesas",
    "Pacific/Midway", "Pacific/Ponape", "Pacific/Saipan", "Pacific/Truk", "Pacific/Wake",
  ],
};
