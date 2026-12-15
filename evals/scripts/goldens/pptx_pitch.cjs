// Golden output for pptx-pitch, built with the pptx skill's layouts.
const sf = require(process.env.SF_SKILLS + "/pptx/scripts/layouts.js");
(async () => {
  const d = sf.deck({ title: "Tidewell" });
  sf.titleSlide(d, { title: "Tidewell", subtitle: "Scheduling for home-care agencies · Seed round", notes: "Introduce Priya and Tom; one line on what Tidewell does." });
  sf.bulletsSlide(d, { title: "Coordinators lose hours a day to rota chaos", bullets: ["2–3 hours a day on the phone rearranging visits", "Missed and late visits: the top complaint from families", "Agencies lose about 1 in 5 carers a year, often over chaotic rotas"], notes: "The problem in the coordinator's words." });
  sf.bulletsSlide(d, { title: "Tidewell matches carers, plans routes and handles sick calls", bullets: ["Matches carers to client visits", "Plans each carer's route", "Swaps visits in minutes when someone calls in sick"], notes: "Demo screenshot optional here." });
  sf.chartSlide(d, { title: "ARR grew 2.6× in 2026", type: "column", labels: ["Q1", "Q2", "Q3", "Q4"], series: [{ name: "ARR (£k)", values: [140, 205, 290, 365] }], format: "£#,##0", takeaway: "38 paying agencies, up from 11 a year ago; average contract £9,600.", notes: "ARR by quarter, 2026." });
  sf.bigNumberSlide(d, { title: "Agencies keep their carers", number: "14%", label: "Carer turnover after 12+ months on Tidewell", context: "Sector average: 21%. Late visits down 41%; coordinators save 1.5 hours a day.", notes: "Our strongest outcome." });
  sf.bulletsSlide(d, { title: "10,000 UK agencies, most still on spreadsheets", bullets: ["About 10,000 home-care agencies in the UK", "Same fragmented market in Ireland, the Netherlands and Australia", "38 customers today, covering about 4,100 carers"], notes: "Bottom-up market." });
  sf.twoColumnSlide(d, { title: "Built for agencies, not hospitals", left: { heading: "Rostering suites", bullets: ["Built for hospitals", "Expensive, slow to set up"] }, right: { heading: "Spreadsheets and WhatsApp", bullets: ["What most agencies use", "No routing, no swaps"] }, notes: "Why we win." });
  sf.bulletsSlide(d, { title: "A team that has run an agency and built routing", bullets: ["Priya Nair, CEO: ran a 300-carer agency for 8 years", "Tom Ellery, CTO: logistics routing", "9 staff"], notes: "Founder-market fit." });
  sf.bigNumberSlide(d, { title: "Raising £2.5M to reach £1.5M ARR by end of 2027", number: "£2.5M", label: "Seed round", context: "4 sales reps · payroll integration · Ireland launch in 2027 · target 150 agencies", notes: "The ask, and what it buys." });
  await sf.save(d, process.argv[2]);
})();
