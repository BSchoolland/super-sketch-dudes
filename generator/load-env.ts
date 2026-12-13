// Imported first, so every setting read as its module loads sees generator/.env and the machine config.
import { loadGeneratorEnv } from "./env";

loadGeneratorEnv();
