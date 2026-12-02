import { ethers } from "ethers";
import fs from "fs";
const abi = JSON.parse(fs.readFileSync("build/contracts_TradeJournal_sol_TradeJournal.abi","utf8"));
const provider = new ethers.JsonRpcProvider("https://testnet.hsk.xyz");
const J = "0x78931718cc532f1196857f51bEf81DDA1Ec96C75";
const AGENT = "0x92049c817f9568F387464723296bbb991Df5Df46";
const TUSDT = "0xD57a8171b83E154145f47DcE512786173a9A36ca";
const journal = new ethers.Contract(J, abi, provider);
const count = Number(await journal.tradeCount());
const killed = await journal.killed();
const erc20 = new ethers.Contract(TUSDT, ["function balanceOf(address) view returns (uint256)","function decimals() view returns (uint8)"], provider);
const bal = await erc20.balanceOf(AGENT);
const trades = [];
for (let i=0;i<count;i++){
  const t = await journal.trades(i);
  trades.push({id:i, timestamp:Number(t.timestamp), pool:t.pool, buy:t.buy, sizeUsdt:Number(t.sizeUsdt)/1e6, price: Number(ethers.formatUnits(t.price,18)), pnlUsdt: Number(t.pnlUsdt)/1e6, closed:t.closed});
}
console.log(JSON.stringify({tradeCount:count, killed, tUsdtBalance: Number(bal)/1e6, trades}, null, 2));
