// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title TradeJournal — on-chain record of the Gogo HSK agent's trades + risk limits.
/// @notice This is the smart-contract component the HSK hackathon requires to be
/// deployed on HSK Chain mainnet (winners + demo-selected teams must deploy).
/// The agent itself runs off-chain; every executed trade and every risk event
/// (stop-loss hit, kill switch) is journaled here so judges can verify the
/// agent actually traded with strict risk controls, on-chain.
/// @dev Deploy: testnet (133) first, then mainnet (177) BEFORE the 3 Dec submit.
/// Verify source on Blockscout and list the address in the DoraHacks submission.
contract TradeJournal {
    address public owner;
    address public agent; // off-chain agent wallet allowed to log trades

    uint256 public maxTradeUsdt;      // in 6-decimal USDT units, e.g. 25_000000
    uint256 public dailyLossLimitUsdt;
    uint256 public maxExposureUsdt;
    bool public killed;
    string public killReason;

    struct Trade {
        uint256 timestamp;
        address pool;
        bool buy;            // true = buy base with USDT, false = sell base for USDT
        uint256 sizeUsdt;    // 6 decimals
        uint256 price;       // USDT per base, 18-decimal fixed point
        int256 pnlUsdt;      // realised P&L on close, 6 decimals (0 while open)
        bool closed;
    }

    Trade[] public trades;
    uint256 public dayPnlUsdt; // signed, tracked off-chain per day; stored as int via event
    int256 public dayPnl;

    event TradeLogged(uint256 indexed id, address indexed pool, bool buy, uint256 sizeUsdt, uint256 price);
    event TradeClosed(uint256 indexed id, int256 pnlUsdt);
    event Killed(string reason);
    event Rearmed();
    event LimitsUpdated(uint256 maxTradeUsdt, uint256 dailyLossLimitUsdt, uint256 maxExposureUsdt);

    modifier onlyOwner() { require(msg.sender == owner, "not owner"); _; }
    modifier onlyAgent() { require(msg.sender == agent, "not agent"); _; }

    constructor(address agent_, uint256 maxTradeUsdt_, uint256 dailyLossLimitUsdt_, uint256 maxExposureUsdt_) {
        owner = msg.sender;
        agent = agent_;
        maxTradeUsdt = maxTradeUsdt_;
        dailyLossLimitUsdt = dailyLossLimitUsdt_;
        maxExposureUsdt = maxExposureUsdt_;
    }

    function setAgent(address agent_) external onlyOwner { agent = agent_; }
    function setLimits(uint256 maxTradeUsdt_, uint256 dailyLossLimitUsdt_, uint256 maxExposureUsdt_) external onlyOwner {
        maxTradeUsdt = maxTradeUsdt_; dailyLossLimitUsdt = dailyLossLimitUsdt_; maxExposureUsdt = maxExposureUsdt_;
        emit LimitsUpdated(maxTradeUsdt_, dailyLossLimitUsdt_, maxExposureUsdt_);
    }

    /// @notice Log a trade the agent just executed on HSKSwap. Enforces caps on-chain.
    function logTrade(address pool, bool buy, uint256 sizeUsdt, uint256 price) external onlyAgent returns (uint256 id) {
        require(!killed, "killed");
        require(sizeUsdt <= maxTradeUsdt, "size > max trade");
        id = trades.length;
        trades.push(Trade(block.timestamp, pool, buy, sizeUsdt, price, 0, false));
        emit TradeLogged(id, pool, buy, sizeUsdt, price);
    }

    function closeTrade(uint256 id, int256 pnlUsdt) external onlyAgent {
        require(id < trades.length && !trades[id].closed, "bad id");
        trades[id].closed = true;
        trades[id].pnlUsdt = pnlUsdt;
        dayPnl += pnlUsdt;
        emit TradeClosed(id, pnlUsdt);
        if (dayPnl <= -int256(dailyLossLimitUsdt)) {
            killed = true; killReason = "daily loss limit hit";
            emit Killed(killReason);
        }
    }

    function kill(string calldata reason) external onlyOwner {
        killed = true; killReason = reason; emit Killed(reason);
    }
    function rearm() external onlyOwner { killed = false; killReason = ""; emit Rearmed(); }
    function tradeCount() external view returns (uint256) { return trades.length; }
}
