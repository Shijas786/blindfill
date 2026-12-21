// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {FHE, ebool, euint8, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

interface IConfidentialLedger {
    function confidentialTransferFrom(address from, address to, euint64 amount) external returns (euint64);
    function confidentialTransfer(address to, euint64 amount) external returns (euint64);
}

/// @notice Sealed-ask fill for one fixed lot of 100.00 mock EUR, paid in mock USD
/// cents. A merchant locks an encrypted maximum price and the matching budget;
/// exactly three named dealers may each post one encrypted ask and fund the lot.
/// The contract picks the lowest eligible ask under FHE. Only the winning slot
/// (1..3, or 0 for no fill) is ever made publicly decryptable.
contract BlindFill is ZamaBscConfig {
    uint64 public constant LOT_EUR_CENTS = 10_000;
    uint8 public constant SLOTS = 3;
    uint48 public constant MIN_WINDOW = 60;
    uint48 public constant MAX_WINDOW = 7 days;
    uint48 public constant SETTLE_GRACE = 1 days;

    enum Stage {
        None,
        Open,
        Closed,
        Filled,
        NoFill,
        Expired
    }

    struct Order {
        address merchant;
        uint48 bidDeadline;
        uint48 closedAt;
        Stage stage;
        uint8 bids;
        uint8 winner;
        address[3] dealers;
        uint48[3] bidAt;
        // Merchant's encrypted maximum and what the ledger actually moved for it.
        euint64 maxPrice;
        euint64 budget;
        // maxPrice when fully funded, otherwise zero, so nothing can qualify.
        euint64 cap;
        // Lowest eligible ask; only readable by the merchant and winner after settlement.
        euint64 price;
        euint8 result;
        euint64 delivered;
        euint64 paid;
        euint64 change;
    }

    struct Quote {
        euint64 ask;
        euint64 funded;
        ebool eligible;
        euint64 refund;
    }

    IConfidentialLedger public immutable eur;
    IConfidentialLedger public immutable usd;
    uint256 public orderCount;

    mapping(uint256 => Order) private _orders;
    mapping(uint256 => Quote[3]) private _quotes;

    event Opened(uint256 indexed id, address indexed merchant, address[3] dealers, uint48 bidDeadline);
    event Bid(uint256 indexed id, uint8 indexed slot, address indexed dealer);
    event Closed(uint256 indexed id, euint8 result, uint8 bids);
    event Settled(uint256 indexed id, uint8 winner, address dealer);
    event Expired(uint256 indexed id);

    error InvalidTerms();
    error Unauthorized();
    error WrongStage();
    error LateBid();
    error AlreadyBid();
    error TooEarly();
    error InvalidResult();

    constructor(IConfidentialLedger eur_, IConfidentialLedger usd_) {
        if (address(eur_) == address(0) || address(usd_) == address(0) || address(eur_) == address(usd_)) {
            revert InvalidTerms();
        }
        eur = eur_;
        usd = usd_;
    }

    function order(uint256 id) external view returns (Order memory) {
        return _orders[id];
    }

    function quote(uint256 id, uint8 slot) external view returns (Quote memory) {
        if (slot == 0 || slot > SLOTS) revert InvalidTerms();
        return _quotes[id][slot - 1];
    }

    /// @dev The caller must have made this contract an operator on the USD ledger.
    function open(address[3] calldata dealers, uint48 bidDeadline, externalEuint64 maxPrice, bytes calldata proof)
        external
        returns (uint256 id)
    {
        if (bidDeadline < block.timestamp + MIN_WINDOW || bidDeadline > block.timestamp + MAX_WINDOW) {
            revert InvalidTerms();
        }
        for (uint256 i; i < SLOTS; i++) {
            address d = dealers[i];
            if (d == address(0) || d == msg.sender || d == address(this) || d == address(eur) || d == address(usd)) {
                revert InvalidTerms();
            }
            for (uint256 j; j < i; j++) {
                if (dealers[j] == d) revert InvalidTerms();
            }
        }
        if (proof.length == 0) revert InvalidTerms();

        id = ++orderCount;
        Order storage o = _orders[id];
        o.merchant = msg.sender;
        o.bidDeadline = bidDeadline;
        o.dealers = dealers;
        o.stage = Stage.Open;

        o.maxPrice = FHE.fromExternal(maxPrice, proof);
        FHE.allowThis(o.maxPrice);
        FHE.allow(o.maxPrice, msg.sender);
        o.budget = _pull(usd, msg.sender, o.maxPrice);
        FHE.allow(o.budget, msg.sender);
        o.cap = FHE.select(FHE.eq(o.budget, o.maxPrice), o.maxPrice, FHE.asEuint64(0));
        FHE.allowThis(o.cap);

        emit Opened(id, msg.sender, dealers, bidDeadline);
    }

    /// @dev The caller must have made this contract an operator on the EUR ledger.
    function bid(uint256 id, externalEuint64 ask, bytes calldata proof) external {
        Order storage o = _orders[id];
        if (o.stage != Stage.Open) revert WrongStage();
        if (block.timestamp >= o.bidDeadline) revert LateBid();
        uint256 s = _slotOf(o, msg.sender);
        if (o.bidAt[s] != 0) revert AlreadyBid();
        if (proof.length == 0) revert InvalidTerms();

        o.bidAt[s] = uint48(block.timestamp);
        o.bids++;
        Quote storage q = _quotes[id][s];
        q.ask = FHE.fromExternal(ask, proof);
        FHE.allowThis(q.ask);
        FHE.allow(q.ask, msg.sender);
        q.funded = _pull(eur, msg.sender, FHE.asEuint64(LOT_EUR_CENTS));
        FHE.allow(q.funded, msg.sender);
        ebool priced = FHE.and(FHE.gt(q.ask, 0), FHE.le(q.ask, o.cap));
        q.eligible = FHE.and(priced, FHE.eq(q.funded, LOT_EUR_CENTS));
        FHE.allowThis(q.eligible);

        emit Bid(id, uint8(s + 1), msg.sender);
    }

    /// @notice Anyone may close once all dealers have bid or the deadline passed.
    function close(uint256 id) external {
        Order storage o = _orders[id];
        if (o.stage != Stage.Open) revert WrongStage();
        if (o.bids < SLOTS && block.timestamp < o.bidDeadline) revert TooEarly();

        euint64 best = FHE.asEuint64(type(uint64).max);
        euint8 slot = FHE.asEuint8(0);
        for (uint256 s; s < SLOTS; s++) {
            if (o.bidAt[s] == 0) continue;
            Quote storage q = _quotes[id][s];
            // Strict comparison keeps the earlier slot on ties.
            ebool better = FHE.and(q.eligible, FHE.lt(q.ask, best));
            best = FHE.select(better, q.ask, best);
            slot = FHE.select(better, FHE.asEuint8(uint8(s + 1)), slot);
        }
        o.price = best;
        FHE.allowThis(best);
        o.result = FHE.makePubliclyDecryptable(slot);
        FHE.allowThis(o.result);
        o.stage = Stage.Closed;
        o.closedAt = uint48(block.timestamp);

        emit Closed(id, o.result, o.bids);
    }

    /// @notice Anyone may settle with the KMS-signed public decryption of `result`.
    function settle(uint256 id, uint8 winner, bytes calldata decryptionProof) external {
        Order storage o = _orders[id];
        if (o.stage != Stage.Closed) revert WrongStage();
        if (winner > SLOTS) revert InvalidResult();
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = euint8.unwrap(o.result);
        FHE.checkSignatures(handles, abi.encode(winner), decryptionProof);

        o.winner = winner;
        o.stage = winner == 0 ? Stage.NoFill : Stage.Filled;
        if (winner == 0) {
            _refundAll(id, o);
            emit Settled(id, 0, address(0));
            return;
        }

        uint256 w = winner - 1;
        address dealer = o.dealers[w];
        address merchant = o.merchant;
        Quote storage q = _quotes[id][w];

        o.delivered = _push(eur, merchant, q.funded);
        FHE.allow(o.delivered, dealer);
        o.paid = _push(usd, dealer, o.price);
        FHE.allow(o.paid, merchant);
        o.change = _push(usd, merchant, FHE.sub(o.budget, o.price));
        FHE.allow(o.price, merchant);
        FHE.allow(o.price, dealer);
        for (uint256 s; s < SLOTS; s++) {
            if (s != w) _refundDealer(id, o, s);
        }
        emit Settled(id, winner, dealer);
    }

    /// @notice Liveness fallback if no one settles within the grace period.
    function expire(uint256 id) external {
        Order storage o = _orders[id];
        if (o.stage != Stage.Closed) revert WrongStage();
        if (block.timestamp < uint256(o.closedAt) + SETTLE_GRACE) revert TooEarly();
        o.stage = Stage.Expired;
        _refundAll(id, o);
        emit Expired(id);
    }

    function _refundAll(uint256 id, Order storage o) private {
        o.change = _push(usd, o.merchant, o.budget);
        for (uint256 s; s < SLOTS; s++) {
            _refundDealer(id, o, s);
        }
    }

    function _refundDealer(uint256 id, Order storage o, uint256 s) private {
        if (o.bidAt[s] == 0) return;
        Quote storage q = _quotes[id][s];
        q.refund = _push(eur, o.dealers[s], q.funded);
    }

    function _slotOf(Order storage o, address who) private view returns (uint256) {
        for (uint256 s; s < SLOTS; s++) {
            if (o.dealers[s] == who) return s;
        }
        revert Unauthorized();
    }

    function _pull(IConfidentialLedger token, address from, euint64 amount) private returns (euint64 moved) {
        FHE.allowTransient(amount, address(token));
        moved = token.confidentialTransferFrom(from, address(this), amount);
        FHE.allowThis(moved);
    }

    function _push(IConfidentialLedger token, address to, euint64 amount) private returns (euint64 moved) {
        FHE.allowTransient(amount, address(token));
        moved = token.confidentialTransfer(to, amount);
        FHE.allowThis(moved);
        FHE.allow(moved, to);
    }
}
