/* What students said about faculty in the WhatsApp groups "29 FFCS 2.1", "FFCS'30 3.0" and "MICdonald's"
 * (23-31 Oct 2026), for the 25BCE courses. Keyed by employee (ERP) number, so a note lands on exactly that
 * teacher (first-years asking about "Manikandan P" or "Sakthivel R" are other people and were left out).
 *   lenient: +1 marks generously / chill, -1 strict or harsh marking, 0 mixed or just "good"
 *   avg:     the class average students report: "high" (topper-heavy class) | "mid" | null (not said)
 *   avoid:   told outright not to take
 *   people:  how many different people said it. One person's word counts half and can't mark a teacher
 *            "avoid" on its own (people troll or hold grudges); two or more who agree count in full.
 *   says:    the messages, shortened
 * Edit freely: the planner and the VTOP panel read this file as-is. */
globalThis.FFCS_NOTES = {
  source: "WhatsApp groups \"29 FFCS 2.1\", \"FFCS'30 3.0\", \"MICdonald's\", 23-31 Oct 2026",
  notes: {
    // ---- BASTS102 Soft skills (the vendor is the "teacher")
    "ETHNUS": { name: "ETHNUS (APT)", lenient: 1, avg: null, people: 1, says: ["Switch to Ethnus: chill, free attendance, practice questions and games in class, full DA marks"] },
    // ---- BACSE203 Computer Networks
    "50564": { name: "HEMANTH C", lenient: 1, avg: null, people: 2, says: ["Hemanth is chill", "pretty chill and gives marks, especially teaches very well"] },
    "53669": { name: "LATHA P", lenient: 0, avg: null, people: 1, says: ["Recommended once for Computer Networks"] },
    "54827": { name: "DHIVYA R", lenient: 0, avg: null, people: 1, says: ["Had her for Cloud Computing: kinda ok, marks for what you write"] },
    "53030": { name: "DEEPA NIVETHIKA S", lenient: 0, avg: "high", people: 1, says: ["Good teacher, a little lenient correcting if you've written, but the average goes high", "Her app ratings: vibe 1/5, leniency 1/5"] },
    "51754": { name: "RADHA R", lenient: 0, avg: null, people: 1, says: ["Suggested once (CSE CPS list)"] },
    // ---- BACSE204 Software Engineering
    "51672": { name: "RISHIKESHAN C A", lenient: 1, avg: "mid", people: 2, says: ["Pick Rishikeshan, so chill with the kids", "Recommended again when asked for good teaching + not too high average"] },
    "53034": { name: "ELAKIYA E", lenient: 0, avg: null, people: 1, says: ["Elakiya E works too"] },
    "52215": { name: "SUGUNA", lenient: 1, avg: null, people: 1, says: ["Yaps a lot, but marks are ok"] },
    "52284": { name: "BRINDHA S", lenient: 0, avg: "high", people: 1, says: ["Teaches really well, but the average is pretty high"] },
    "52303": { name: "REENA ROY R", lenient: 0, avg: null, people: 1, says: ["Teaches well, makes you write notes"] },
    "53646": { name: "VIVEKANANDAN M", lenient: 1, avg: null, people: 2, says: ["Chill af; gives marks if your handwriting is good, else won't read the answers", "A chill faculty"] },
    "51329": { name: "A. K ILAVARASI", lenient: 0, avg: null, people: 1, says: ["Ilavarasi is good for SE"] },
    // ---- BACSE205 Fundamentals of AI and ML
    "53598": { name: "TAHIR MUJTABA", lenient: -1, avg: null, avoid: true, people: 3, says: ["Don't take Tahir", "Bad correction, not easy to deal with, gave a 0 on a DA he lost, failed many (F at 37)", "Heard he's \"a bit psycho\"", "(Two others suggested him: \"Tahir sir (best)\", \"tahir / kavipriya\")"] },
    "53566": { name: "SELLAM V", lenient: 0, avg: null, people: 1, says: ["Sellam ma'am (better)"] },
    "53388": { name: "KAVIPRIYA G", lenient: 0, avg: null, people: 1, says: ["Suggested once: \"Tahir / Kavipriya\""] },
    "52610": { name: "DOMINIC SAVIO M", lenient: -1, avg: null, avoid: true, people: 2, says: ["Blacklisted: bad marking, strict, doesn't teach well", "Dominic vs Rajesh M: \"trash vs trash\""] },
    "50403": { name: "RAJESH M", lenient: -1, avg: null, avoid: true, people: 1, says: ["Dominic vs Rajesh M: \"trash vs trash\" (one person)"] },
    "50577": { name: "RENTA CHINTALA BHARGAVI", lenient: 0, avg: null, people: 1, says: ["Very good (for Fundamentals of AI/ML)"] },
    "52338": { name: "D JEYA MALA", lenient: -1, avg: null, avoid: true, people: 2, says: ["DO NOT TAKE Jeya Mala: she's the reason my class got the lowest in the whole batch for Python", "\"True, she cares more about breakfast than marks\""] },
    // ---- BAMAT205 Discrete Mathematics and Linear Algebra
    "51020": { name: "VIDHYA V", lenient: 1, avg: null, people: 1, says: ["Vidhya V goated"] },
    "52253": { name: "SAURABH CHANDRA MAURY", lenient: 0, avg: null, people: 2, says: ["Peak, was my DMLA faculty", "\"No Saurabh, traumatized me in 1st sem\""] },
    "52265": { name: "ASHIS BERA", lenient: -1, avg: null, avoid: true, people: 4, says: ["Don't keep Ashish Bera: reduces marks without any reason", "\"Bad\" / \"Kharab\"", "\"Bad, very bad marking\"", "(One senior said: teaching is bad but gave 30/30 internals to everyone)"] },
    "52850": { name: "PULAK KONAR", lenient: -1, avg: null, avoid: true, people: 1, says: ["Heard Pulak Konar is bad (one person)"] },
    "52318": { name: "AMIT KUMAR RAHUL", lenient: 1, avg: null, people: 5, says: ["Lectures okayish but very lenient marking, chill", "Teaches pretty well; average is manageable if there are few 9-pointers", "\"GOATED\", but \"a little higher avg\"", "\"Amit isn't that great. Beware\" (one senior)"] },
    "52270": { name: "ANKIT KUMAR", lenient: 0, avg: null, people: 6, says: ["Very professional, keeps to himself; fair correction, normal average", "Great lectures, very fair (not lenient) marking", "\"Ankit Kumar da goat\" (two people)", "Took calculus for me, wouldn't recommend"] },
    "54170": { name: "MOHD IMRAN IDRISI", lenient: 0, avg: "mid", people: 2, says: ["Good teacher, will recommend", "Listed as good without a too-high class average"] },
    "54793": { name: "MEGALA M", lenient: -1, avg: null, avoid: true, people: 4, says: ["\"Dont go for Megala M\"", "\"Just don't take Megala M, whatever you do, don't\"", "\"Don't\" / \"Don't take\" (two more people)"] },
    "54965": { name: "FATHIMA SAFIKAA S N", lenient: 0, avg: "mid", people: 3, says: ["Great at teaching, class average is mid, approachable", "Pick her: new prof, was my multivariable calculus prof", "\"Fathima Safika 💯\""] },
    "52237": { name: "PROSENJIT PAUL", lenient: 0, avg: null, people: 4, says: ["\"Prosenjit Paul is goated\" / \"goat, take him if you have the chance\"", "\"Bad accent, otherwise goated\"", "Picked over Jayagopal by three people"] },
    "51016": { name: "DEVI YAMINI S", lenient: 0, avg: "mid", people: 3, says: ["Good without a too-high class average", "\"Heard good things about her\" (two people)"] },
    "52271": { name: "OM NAMHA SHIVAY", lenient: -1, avg: null, avoid: true, people: 1, says: ["\"Never take Om Namha Shivay\" (one person)"] },
    "52201": { name: "RAJIVGANTHI CHINNATHAMBI", lenient: 1, avg: null, people: 1, says: ["Really chill; teaching mid to good"] },
    // ---- BACSE324 Embedded Systems Architecture
    "51711": { name: "FLORENCE GNANA POOVATHY J", lenient: 1, avg: null, people: 1, says: ["Florence is good, marking is lenient"] },
    "50411": { name: "GUGA PRIYA G", lenient: 1, avg: null, people: 2, says: ["Heard Guga Priya is good", "DAs: gives marks"] },
    "50423": { name: "PRAKASH V", lenient: 0, avg: null, people: 1, says: ["Prakash, Abraham, Guga Priya, Chanthini are good"] },
    "50426": { name: "ABRAHAM SUDHARSON PONRAJ", lenient: 0, avg: "high", people: 2, says: ["Prakash, Abraham, Guga Priya, Chanthini are good", "Good, but super high average (for Java)"] },
    "51707": { name: "CHANTHINI BASKAR", lenient: 0, avg: null, people: 2, says: ["Prakash, Abraham, Guga Priya, Chanthini are good", "Chanthini Baskar, Prakash V, Sofana Reka are fine (recommended her twice)"] },
    "50906": { name: "SOFANA REKA S", lenient: 0, avg: null, people: 1, says: ["Good, that's what I've heard"] },
    "53070": { name: "SRITAMA ROY", lenient: 0, avg: null, avoid: true, people: 2, says: ["Chill, doesn't care, but hard to understand and marks randomly", "\"Ewww Sritama Roy again\""] },
    "50066": { name: "REVATHI S", lenient: -1, avg: "high", avoid: true, people: 4, says: ["Expects more, teaches really well, but high average", "\"Go to Revathi S if you're a masochist\"", "\"Heard she's bad\"", "\"Revathi is bad\""] },
    "50358": { name: "MANOJ KUMAR R", lenient: 0, avg: null, people: 1, says: ["My goat: a little strict in class but chill and nice, teaches really well"] },
    "53711": { name: "PUGAZHENTHI R", lenient: 1, avg: null, people: 1, says: ["Teaching is very average, but gives marks"] },
    // ---- BACSE339 Distributed Ledger Technology
    "50410": { name: "SANDHYA P", lenient: 0, avg: "high", people: 1, says: ["High class average (about 39.4), takes leave a lot and reschedules classes"] },
    // ---- BACSE345 Cloud Automation Technologies
    "52200": { name: "PRIYADARSHINI R R", lenient: -1, avg: null, people: 1, says: ["Very bad, very strict (one student; vitfac reviews are positive)"] },
    // ---- BAHUM108 Public Policy and Administration
    "53380": { name: "ARUN KUMAR G", lenient: 1, avg: null, people: 1, says: ["Chill teacher; took his class on an industrial visit, \"go for him if you don't mind learning\""] },
  },
};
