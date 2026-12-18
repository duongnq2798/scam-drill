// Simulated parents (Claude vs Claude, text only, no Twilio). See `npm run sim -- --help`.
import "dotenv/config";
import { main } from "../src/sim/cli.js";

process.exitCode = await main(process.argv.slice(2), process.env);
