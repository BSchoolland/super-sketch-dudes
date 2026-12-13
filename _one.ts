import { moderate } from "./generator/moderate";
console.log(JSON.stringify(await moderate("/tmp/modrun/gen-ee15-81362c.png", "SAD DAD", "/tmp/modrun/costtest")));
