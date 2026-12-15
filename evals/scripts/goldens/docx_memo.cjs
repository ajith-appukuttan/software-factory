// Golden output for docx-memo, built with the docx skill's helpers.
const sf = require(process.env.SF_SKILLS + "/docx/scripts/build_docx.js");
(async () => {
  const doc = sf.document({
    title: "We're moving to 220 Canal Road",
    subtitle: "To all staff · from Facilities",
    children: [
      sf.para("Our last working day at 14 Harbour St is **Friday 12 June**. From **Monday 15 June** we work from the 3rd and 4th floors of 220 Canal Road."),
      sf.heading("What's changing", 1),
      sf.bullets([
        "3rd floor: hot desks. 4th floor: quiet zone and meeting rooms.",
        "Six meeting rooms, booked through the Rooms app.",
        "Parking: 40 spaces, by permit from Facilities (apply by 5 June; first come, first served). Bike store in the basement with 60 racks.",
      ]),
      sf.heading("Key dates", 1),
      sf.table([
        ["Date", "What happens"],
        ["Fri 5 June", "Deadline for parking permit requests"],
        ["Mon 8 June", "Packing crates delivered"],
        ["Wed 10 June", "Your desk packed and labelled by end of day"],
        ["Thu 11 June", "Brightline Removals move everything (evening)"],
        ["Fri 12 June", "Last day at Harbour St; take your laptop home"],
        ["Sat 13 June", "Harbour St alarm codes stop working"],
        ["Mon 15 June", "Canal Road opens; collect your access card"],
      ], { widths: [25, 75] }),
      sf.heading("What you need to do", 1),
      sf.numbered([
        "Pack your own desk by the end of Wednesday 10 June and label each crate with your name and new floor (stickers are in the kitchen).",
        "**Don't pack monitors or docks**: IT moves them.",
        "Take your laptop home on Friday 12 June.",
        "On Monday 15 June, collect your access card from reception at Canal Road. Bring photo ID.",
      ]),
      sf.heading("Questions", 1),
      sf.para("Ask Maya Chen in Facilities: maya.chen@example.com."),
    ],
  });
  await sf.save(doc, process.argv[2]);
})();
