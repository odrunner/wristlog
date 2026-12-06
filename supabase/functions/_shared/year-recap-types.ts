// The stored shape of a member's "Year on the Wrist" recap (year_recaps.recap).
// build-year-recap writes it once; the app, the share picture and the public
// share-recap page read it. A stored row is never rebuilt, so a change here is
// a change to every row already written: add fields, never rename or drop.
//
// Dates are local "YYYY-MM-DD" strings, as logs.date is.

// A watch as a slide shows it. `private` means "not publicly nameable": true
// for every watch_privacy except null, empty or "public" (followers-only,
// friends-only and any unknown value included), the monthly share page's
// rule. The in-app slides still name such a watch, it is the member's own
// view; the public view blanks it to
// { id: "", brand: "", name: "", image: null, private: true }.
export type WatchRef = { id: string; brand: string; name: string; image: string | null; private: boolean };

export type Slide =
  | { kind: "numbers"; wears: number; days: number; watches: number }
  | { kind: "top"; top: { watch: WatchRef; days: number }[] } // 1 to 3 entries
  | { kind: "day"; dow: number; wears: number; watch: WatchRef | null } // dow 0 = Sunday
  | { kind: "month"; month: number; wears: number; streak: { days: number; start: string; end: string } | null } // month 1 = January
  | { kind: "comeback"; watch: WatchRef; gapDays: number }
  | { kind: "arrivals"; count: number; watches: WatchRef[] } // up to 6 shown
  | { kind: "brands"; brand: string; share: number; basis: "wears" | "collection" } // share 0..100 integer
  | { kind: "bench"; readings: number; watches: number; ticks: number }
  | { kind: "accurate"; watch: WatchRef; rate: number }
  | {
    kind: "kudos";
    received: number;
    given: number;
    post: { logId: string; watch: WatchRef; likes: number; photoUrl: string | null; public: boolean } | null;
  }
  | { kind: "fan"; name: string; avatar: string | null; kudos: number };

export type YearType = "daily" | "loyalist" | "weekender" | "rotator" | "regulator" | "collector" | "newcomer";

export type CardNumber = {
  key: "wears" | "days" | "watches" | "arrivals" | "readings" | "best_rate" | "kudos";
  value: number;
};

export type YearRecap = {
  year: number;
  cutoff: string; // "2026-12-11", the last day counted
  displayName: string;
  eligible: boolean; // at least 2 earned slides
  slides: Slide[]; // earned slides only, in spec order; the in-app view
  type: YearType;
  pub: { // the ONLY part the picture and the public page may read
    hero: WatchRef | null; // never a private (not publicly nameable) watch
    numbers: CardNumber[]; // up to 4; as few as 1 (a year of arrivals and brands only)
    slides: Slide[]; // same order; private watches blanked, non-public post photo and log id removed, no "fan", no brand only private watches carry
  };
};
