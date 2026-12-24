// The same record suits a chemist, a clinician and a historian; the words don't.
// A field changes wording and suggestions only. Data, rules and screens are shared.
import { state, STATUS } from "./core.js";

const base = {
  noun: ["experiment", "experiments"], outcomes: { succeeded: "Worked", failed: "Didn’t work", inconclusive: "Inconclusive", not_run: "Planned" },
  labels: { hypothesis: "Hypothesis", method: "Method", metrics: "Measurements", setup: "Conditions" },
  hints: { title: "What are you trying?", hypothesis: "What do you expect, and why?", method: "Materials, setup and steps", metric: ["Yield", "82%"], tags: "calibration, pilot", finding: "One sentence you could defend.", note: "Protocol, July" },
  setup: ["Date", "Location", "Equipment", "Version"], metrics: []
};
const field = (name, sub, icon, rest) => ({ name, sub, icon, ...base, ...rest, labels: { ...base.labels, ...rest.labels }, hints: { ...base.hints, ...rest.hints } });

export const FIELDS = {
  lab: field("Lab science", "Biology, chemistry, physics, materials", "flask", {
    hints: { title: "Knockdown of gene X in HeLa cells", method: "Samples, reagents and steps", metric: ["Viability", "82%"], tags: "western blot, pilot", finding: "Knockdown of gene X slows proliferation.", note: "Annealing protocol, July" },
    setup: ["Sample or cell line", "Passage or batch", "Reagent lot", "Temperature", "Instrument", "Replicates"], metrics: ["p-value", "n"]
  }),
  computational: field("Computing and AI", "Machine learning, simulation, data", "chip", {
    hints: { title: "Label smoothing on the small vision model", method: "Data, configuration and steps", metric: ["Accuracy", "0.91"], tags: "vision, calibration", finding: "Dropout above 0.6 stops small models from learning.", note: "Training notes, July" },
    setup: ["Model", "Dataset and version", "Code commit", "Seed", "Learning rate", "Hardware"], metrics: ["Validation loss", "Accuracy"]
  }),
  clinical: field("Clinical and health", "Trials, cohorts, public health, nursing", "heart", {
    noun: ["study", "studies"], outcomes: { succeeded: "As predicted", failed: "Not as predicted", inconclusive: "Inconclusive", not_run: "Planned" },
    labels: { method: "Design and participants", metrics: "Results", setup: "Study details" },
    hints: { title: "Text reminders and clinic attendance", hypothesis: "What did you expect, and why?", method: "Design, participants, intervention and comparison. Leave out anything that identifies a person.", metric: ["Odds ratio", "1.4"], tags: "adherence, pilot", finding: "Text reminders improve attendance in adults under 40.", note: "Protocol amendment 2" },
    setup: ["Registration or ethics ID", "Sample size", "Population", "Primary outcome", "Follow-up", "Analysis plan"], metrics: ["95% CI", "p-value", "n"]
  }),
  social: field("Social and behavioural", "Psychology, economics, education, policy", "people", {
    noun: ["study", "studies"], outcomes: { succeeded: "As predicted", failed: "Not as predicted", inconclusive: "Inconclusive", not_run: "Planned" },
    labels: { method: "Design", metrics: "Results", setup: "Study details" },
    hints: { title: "Default options and pension saving", method: "Participants, materials and procedure", metric: ["Effect size", "0.21"], tags: "survey, replication", finding: "Defaults raise enrolment but not long-term saving.", note: "Interview notes, wave 1" },
    setup: ["Sample size", "Population", "Preregistration link", "Instrument or survey", "Exclusions"], metrics: ["Effect size", "p-value", "n"]
  }),
  humanities: field("Humanities", "History, literature, law, archives", "library", {
    noun: ["lead", "leads"], outcomes: { succeeded: "Led somewhere", failed: "Dead end", inconclusive: "Inconclusive", not_run: "To follow" },
    labels: { hypothesis: "What you expect to find", method: "Where you looked", metrics: "Details", setup: "Source details" },
    hints: { title: "Parish registers for the 1840s migration", hypothesis: "What would this show, and why look here?", method: "Archives, collections, editions and search terms", metric: ["Letters read", "140"], tags: "archive, correspondence", finding: "The 1842 letter was written after the treaty, not before.", note: "Reading notes, box 12" },
    setup: ["Archive or library", "Collection", "Box and folder", "Edition or translation", "Date range", "Language"], metrics: []
  }),
  engineering: field("Engineering and field work", "Prototypes, surveys, environment, agriculture", "wrench", {
    noun: ["test", "tests"], outcomes: { succeeded: "Passed", failed: "Failed", inconclusive: "Inconclusive", not_run: "Planned" },
    labels: { hypothesis: "What you expect", method: "Setup and procedure", metrics: "Readings" },
    hints: { title: "Load test of bracket rev C", method: "Rig, site, steps", metric: ["Peak load", "4.2 kN"], tags: "bracket, fatigue", finding: "Rev C holds 4 kN for 10,000 cycles.", note: "Site visit, July" },
    setup: ["Revision", "Site or rig", "Weather or environment", "Instrument and calibration", "Operator"], metrics: ["Peak load", "n"]
  }),
  general: field("Something else", "Or a mix of several", "map", {})
};

export const current = () => FIELDS[state.user?.workspaceField] || FIELDS.general;
export const noun = (count = 1) => current().noun[count === 1 ? 0 : 1];
export const Noun = (count = 1) => { const word = noun(count); return word[0].toUpperCase() + word.slice(1); };
export const aNoun = () => `${/^[aeiou]/.test(noun()) ? "an" : "a"} ${noun()}`;

/** Outcome labels are read all over the app, so they are switched in one place. "Inconclusive" is shared with findings and stays the same everywhere. */
export function applyField() {
  for (const [key, label] of Object.entries(current().outcomes)) STATUS[key][2] = label;
}
export const outcomeOptions = () => ["not_run", "succeeded", "failed", "inconclusive"].map((key) => [key, current().outcomes[key]]);
