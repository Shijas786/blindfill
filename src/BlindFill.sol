// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {
    FHE,
    ebool,
    euint8,
    euint64,
    euint128,
    externalEuint64,
    externalEuint128
} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

interface IConfidentialToken {
    function confidentialTransferFrom(address from, address to, euint64 amount) external returns (euint64);
    function confidentialTransfer(address to, euint64 amount) external returns (euint64);
}

/// @notice Private invoice funding. A supplier encrypts an invoice fingerprint, its
/// amount and the highest fee it accepts. The customer who owes the invoice confirms
/// it with its own encrypted copy, and the contract refuses an invoice that does not
/// match or that is already pledged. Three invited lenders then post sealed fees, each
/// funded with the full amount up front; the cheapest at or under the limit pays the
/// supplier. The pledge is held until the customer repays the lender. Only yes/no
/// results and the winning slot are ever made public. Amounts are in token units.
contract BlindFill is ZamaBscConfig {
    uint8 public constant SLOTS = 3;
    /// @notice Open pledges per customer. The duplicate check compares all of them in one transaction.
    uint8 public constant MAX_PLEDGES = 64;
    uint48 public constant MIN_WINDOW = 60;
    uint48 public constant MAX_WINDOW = 7 days;
    uint48 public constant GRACE = 1 days;

    enum Stage {
        None,
        Submitted,
        Checking,
        Quoting,
        Closed,
        Funded,
        Repaying,
        Repaid,
        Refused,
        NoQuote,
        Expired,
        Released
    }

    struct Invoice {
        address supplier;
        address customer;
        Stage stage;
        uint8 quotes;
        uint8 winner;
        uint8 pledge;
        uint48 window;
        uint48 quoteDeadline;
        // When the public check or the closed result started waiting for its KMS proof.
        uint48 pendingSince;
        address[3] lenders;
        uint48[3] quotedAt;
        euint128 fingerprint;
        euint64 amount;
        // The lower of the supplier's maximum fee and the amount.
        euint64 limit;
        // 1 when the invoice matched and was not pledged, otherwise 0. Public.
        euint8 check;
        // Why it was refused: 1 no match, 2 already pledged. Only for the supplier and customer.
        euint8 reason;
        euint8 result;
        // Winning fee and cash paid out; only for the supplier and the winning lender.
        euint64 fee;
        euint64 advance;
        euint64 outstanding;
        euint8 cleared;
    }

    struct Quote {
        euint64 fee;
        euint64 funded;
        ebool eligible;
        euint64 refund;
    }

    IConfidentialToken public immutable usd;
    uint256 public invoiceCount;

    mapping(uint256 => Invoice) private _invoices;
    mapping(uint256 => Quote[3]) private _quotes;
    mapping(address customer => euint128[64]) private _pledges;
    // One bit per slot of `_pledges` in use.
    mapping(address customer => uint256) private _used;
    mapping(uint256 id => mapping(address auditor => bool)) public isAuditor;

    event Submitted(
        uint256 indexed id, address indexed supplier, address indexed customer, address[3] lenders, uint48 window
    );
    event Confirmed(uint256 indexed id, euint8 check, uint256 compared);
    event Decided(uint256 indexed id, bool accepted, uint48 quoteDeadline);
    event Quoted(uint256 indexed id, uint8 indexed slot, address indexed lender);
    event Closed(uint256 indexed id, euint8 result, uint8 quotes);
    event Settled(uint256 indexed id, uint8 winner, address lender);
    event RepaymentSent(uint256 indexed id, euint8 cleared);
    event RepaymentChecked(uint256 indexed id, bool cleared);
    event PledgeReleased(uint256 indexed id);
    event Expired(uint256 indexed id);
    event AuditorAdded(uint256 indexed id, address indexed auditor);

    error InvalidTerms();
    error Unauthorized();
    error WrongStage();
    error LateQuote();
    error AlreadyQuoted();
    error TooEarly();
    error InvalidResult();
    error RegistryFull();

    constructor(IConfidentialToken usd_) {
        if (address(usd_) == address(0)) revert InvalidTerms();
        usd = usd_;
    }

    function invoice(uint256 id) external view returns (Invoice memory) {
        return _invoices[id];
    }

    function quoteOf(uint256 id, uint8 slot) external view returns (Quote memory) {
        if (slot == 0 || slot > SLOTS) revert InvalidTerms();
        return _quotes[id][slot - 1];
    }

    /// @notice Number of open pledges a customer's next confirmation is compared with.
    function openPledges(address customer) public view returns (uint256 n) {
        for (uint256 used = _used[customer]; used != 0; used &= used - 1) {
            n++;
        }
    }

    /// @notice Supplier: ask for cash against one invoice. Nothing moves and no lender
    /// can read the amount until the customer has confirmed it.
    function submit(
        address customer,
        address[3] calldata lenders,
        uint48 window,
        externalEuint128 fingerprint,
        externalEuint64 amount,
        externalEuint64 maxFee,
        bytes calldata proof
    ) external returns (uint256 id) {
        if (window < MIN_WINDOW || window > MAX_WINDOW || proof.length == 0) revert InvalidTerms();
        if (_reserved(customer) || customer == msg.sender) revert InvalidTerms();
        for (uint256 i; i < SLOTS; i++) {
            address l = lenders[i];
            if (_reserved(l) || l == msg.sender || l == customer) revert InvalidTerms();
            for (uint256 j; j < i; j++) {
                if (lenders[j] == l) revert InvalidTerms();
            }
        }

        id = ++invoiceCount;
        Invoice storage v = _invoices[id];
        v.supplier = msg.sender;
        v.customer = customer;
        v.window = window;
        v.lenders = lenders;
        v.stage = Stage.Submitted;

        v.fingerprint = FHE.fromExternal(fingerprint, proof);
        FHE.allowThis(v.fingerprint);
        FHE.allow(v.fingerprint, msg.sender);
        v.amount = FHE.fromExternal(amount, proof);
        FHE.allowThis(v.amount);
        FHE.allow(v.amount, msg.sender);
        v.limit = FHE.min(FHE.fromExternal(maxFee, proof), v.amount);
        FHE.allowThis(v.limit);
        FHE.allow(v.limit, msg.sender);

        emit Submitted(id, msg.sender, customer, lenders, window);
    }

    /// @notice Customer: confirm the invoice from its own books. In this one transaction
    /// the contract compares both copies, compares the fingerprint with every open pledge
    /// this customer confirmed, and reserves the fingerprint if it is new.
    /// @dev An empty proof is accepted only for handles the caller is already allowed to
    /// use, which lets a customer contract confirm.
    function confirm(uint256 id, externalEuint128 fingerprint, externalEuint64 amount, bytes calldata proof) external {
        Invoice storage v = _invoices[id];
        if (v.stage != Stage.Submitted) revert WrongStage();
        if (msg.sender != v.customer) revert Unauthorized();

        ebool matches = FHE.and(
            FHE.eq(v.fingerprint, FHE.fromExternal(fingerprint, proof)),
            FHE.eq(v.amount, FHE.fromExternal(amount, proof))
        );
        // A zero fingerprint marks an unused or refused reservation.
        matches = FHE.and(matches, FHE.and(FHE.gt(v.amount, 0), FHE.ne(v.fingerprint, 0)));
        (ebool pledged, uint256 compared) = _alreadyPledged(msg.sender, v.fingerprint);
        ebool accepted = FHE.and(matches, FHE.not(pledged));

        v.pledge = _reserve(msg.sender, FHE.select(accepted, v.fingerprint, FHE.asEuint128(0)));
        v.check = FHE.makePubliclyDecryptable(FHE.asEuint8(accepted));
        FHE.allowThis(v.check);
        v.reason = FHE.select(
            matches, FHE.select(pledged, FHE.asEuint8(2), FHE.asEuint8(0)), FHE.asEuint8(1)
        );
        FHE.allowThis(v.reason);
        FHE.allow(v.reason, v.supplier);
        FHE.allow(v.reason, msg.sender);
        v.stage = Stage.Checking;
        v.pendingSince = uint48(block.timestamp);

        emit Confirmed(id, v.check, compared);
    }

    /// @notice Anyone: publish the KMS-signed result of the check. An accepted invoice
    /// opens for quotes and its amount becomes readable by the invited lenders.
    function decide(uint256 id, uint8 accepted, bytes calldata decryptionProof) external {
        Invoice storage v = _invoices[id];
        if (v.stage != Stage.Checking) revert WrongStage();
        _checkPublic(v.check, accepted, 1, decryptionProof);

        if (accepted == 0) {
            v.stage = Stage.Refused;
            _free(v);
            emit Decided(id, false, 0);
            return;
        }
        v.stage = Stage.Quoting;
        v.quoteDeadline = uint48(block.timestamp) + v.window;
        for (uint256 i; i < SLOTS; i++) {
            FHE.allow(v.amount, v.lenders[i]);
        }
        emit Decided(id, true, v.quoteDeadline);
    }

    /// @notice Invited lender: post one sealed fee, funded with the full invoice amount.
    /// @dev The lender must have made this contract an operator on the token.
    function quote(uint256 id, externalEuint64 fee, bytes calldata proof) external {
        Invoice storage v = _invoices[id];
        if (v.stage != Stage.Quoting) revert WrongStage();
        if (block.timestamp >= v.quoteDeadline) revert LateQuote();
        uint256 s = _slotOf(v, msg.sender);
        if (v.quotedAt[s] != 0) revert AlreadyQuoted();

        v.quotedAt[s] = uint48(block.timestamp);
        v.quotes++;
        Quote storage q = _quotes[id][s];
        q.fee = FHE.fromExternal(fee, proof);
        FHE.allowThis(q.fee);
        FHE.allow(q.fee, msg.sender);
        FHE.allowTransient(v.amount, address(usd));
        q.funded = usd.confidentialTransferFrom(msg.sender, address(this), v.amount);
        FHE.allowThis(q.funded);
        FHE.allow(q.funded, msg.sender);
        q.eligible = FHE.and(FHE.le(q.fee, v.limit), FHE.eq(q.funded, v.amount));
        FHE.allowThis(q.eligible);

        emit Quoted(id, uint8(s + 1), msg.sender);
    }

    /// @notice Anyone may close once all lenders have quoted or the deadline passed.
    function close(uint256 id) external {
        Invoice storage v = _invoices[id];
        if (v.stage != Stage.Quoting) revert WrongStage();
        if (v.quotes < SLOTS && block.timestamp < v.quoteDeadline) revert TooEarly();

        euint64 best = FHE.asEuint64(type(uint64).max);
        euint8 slot = FHE.asEuint8(0);
        for (uint256 s; s < SLOTS; s++) {
            if (v.quotedAt[s] == 0) continue;
            Quote storage q = _quotes[id][s];
            // Strict comparison keeps the earlier slot on ties.
            ebool better = FHE.and(q.eligible, FHE.lt(q.fee, best));
            best = FHE.select(better, q.fee, best);
            slot = FHE.select(better, FHE.asEuint8(uint8(s + 1)), slot);
        }
        v.fee = best;
        FHE.allowThis(best);
        v.result = FHE.makePubliclyDecryptable(slot);
        FHE.allowThis(v.result);
        v.stage = Stage.Closed;
        v.pendingSince = uint48(block.timestamp);

        emit Closed(id, v.result, v.quotes);
    }

    /// @notice Anyone may settle with the KMS-signed winning slot. The supplier is paid
    /// the amount less the winning fee, and every losing lender is refunded.
    function settle(uint256 id, uint8 winner, bytes calldata decryptionProof) external {
        Invoice storage v = _invoices[id];
        if (v.stage != Stage.Closed) revert WrongStage();
        _checkPublic(v.result, winner, SLOTS, decryptionProof);

        v.winner = winner;
        if (winner == 0) {
            v.stage = Stage.NoQuote;
            _free(v);
            _refundAll(id, v);
            emit Settled(id, 0, address(0));
            return;
        }

        v.stage = Stage.Funded;
        uint256 w = winner - 1;
        address lender = v.lenders[w];
        FHE.allow(v.fee, v.supplier);
        FHE.allow(v.fee, lender);
        v.advance = _push(v.supplier, FHE.sub(v.amount, v.fee));
        FHE.allow(v.advance, lender);
        // The lender escrowed the full amount, so the fee is its change.
        _quotes[id][w].refund = _push(lender, v.fee);
        v.outstanding = v.amount;
        for (uint256 s; s < SLOTS; s++) {
            if (s != w) _refund(id, v, s);
        }
        emit Settled(id, winner, lender);
    }

    /// @notice Customer: repay the full invoice amount to the winning lender.
    /// @dev The customer must have made this contract an operator on the token. A
    /// shortfall moves nothing, so the pledge stays until `finishRepayment` proves payment.
    function repay(uint256 id) external {
        Invoice storage v = _invoices[id];
        if (v.stage != Stage.Funded) revert WrongStage();
        if (msg.sender != v.customer) revert Unauthorized();

        FHE.allowTransient(v.outstanding, address(usd));
        euint64 moved = usd.confidentialTransferFrom(msg.sender, v.lenders[v.winner - 1], v.outstanding);
        v.outstanding = FHE.sub(v.outstanding, moved);
        FHE.allowThis(v.outstanding);
        v.cleared = FHE.makePubliclyDecryptable(FHE.asEuint8(FHE.eq(v.outstanding, 0)));
        FHE.allowThis(v.cleared);
        v.stage = Stage.Repaying;

        emit RepaymentSent(id, v.cleared);
    }

    /// @notice Anyone: publish whether the repayment cleared. If it did, the pledge is released.
    function finishRepayment(uint256 id, uint8 cleared, bytes calldata decryptionProof) external {
        Invoice storage v = _invoices[id];
        if (v.stage != Stage.Repaying) revert WrongStage();
        _checkPublic(v.cleared, cleared, 1, decryptionProof);
        if (cleared == 1) {
            v.stage = Stage.Repaid;
            _free(v);
        } else {
            v.stage = Stage.Funded;
        }
        emit RepaymentChecked(id, cleared == 1);
    }

    /// @notice Winning lender: give up the pledge, for example after being repaid elsewhere.
    function releasePledge(uint256 id) external {
        Invoice storage v = _invoices[id];
        if (v.stage != Stage.Funded) revert WrongStage();
        if (msg.sender != v.lenders[v.winner - 1]) revert Unauthorized();
        v.stage = Stage.Released;
        _free(v);
        emit PledgeReleased(id);
    }

    /// @notice Lets the supplier show one funded invoice to an auditor: amount, fee and
    /// cash paid out. The fee limit, the fingerprint and losing fees stay sealed.
    /// Decryption rights cannot be taken back.
    function addAuditor(uint256 id, address auditor) external {
        Invoice storage v = _invoices[id];
        if (msg.sender != v.supplier) revert Unauthorized();
        if (v.winner == 0) revert WrongStage();
        if (auditor == address(0)) revert InvalidTerms();
        isAuditor[id][auditor] = true;
        FHE.allow(v.amount, auditor);
        FHE.allow(v.fee, auditor);
        FHE.allow(v.advance, auditor);
        emit AuditorAdded(id, auditor);
    }

    /// @notice Liveness fallback if no KMS proof lands within the grace period: refunds
    /// every lender and drops the reservation.
    function expire(uint256 id) external {
        Invoice storage v = _invoices[id];
        if (v.stage != Stage.Checking && v.stage != Stage.Closed) revert WrongStage();
        if (block.timestamp < uint256(v.pendingSince) + GRACE) revert TooEarly();
        v.stage = Stage.Expired;
        _free(v);
        _refundAll(id, v);
        emit Expired(id);
    }

    /// @dev ORs the comparisons as a tree, which keeps the FHE depth logarithmic.
    function _alreadyPledged(address customer, euint128 fingerprint) private returns (ebool found, uint256 compared) {
        ebool[] memory hits = new ebool[](MAX_PLEDGES);
        uint256 used = _used[customer];
        for (uint256 i; used != 0; i++) {
            if (used & 1 == 1) hits[compared++] = FHE.eq(_pledges[customer][i], fingerprint);
            used >>= 1;
        }
        if (compared == 0) return (FHE.asEbool(false), 0);
        for (uint256 n = compared; n > 1; n = (n + 1) / 2) {
            for (uint256 i; i < n / 2; i++) {
                hits[i] = FHE.or(hits[2 * i], hits[2 * i + 1]);
            }
            if (n % 2 == 1) hits[n / 2] = hits[n - 1];
        }
        found = hits[0];
    }

    function _reserve(address customer, euint128 fingerprint) private returns (uint8 slot) {
        uint256 used = _used[customer];
        while (slot < MAX_PLEDGES && (used >> slot) & 1 == 1) slot++;
        if (slot == MAX_PLEDGES) revert RegistryFull();
        _used[customer] = used | (1 << slot);
        _pledges[customer][slot] = fingerprint;
        FHE.allowThis(fingerprint);
    }

    function _free(Invoice storage v) private {
        _used[v.customer] &= ~(uint256(1) << v.pledge);
    }

    function _checkPublic(euint8 handle, uint8 value, uint8 max, bytes calldata decryptionProof) private {
        if (value > max) revert InvalidResult();
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = euint8.unwrap(handle);
        FHE.checkSignatures(handles, abi.encode(value), decryptionProof);
    }

    function _reserved(address a) private view returns (bool) {
        return a == address(0) || a == address(this) || a == address(usd);
    }

    function _refundAll(uint256 id, Invoice storage v) private {
        for (uint256 s; s < SLOTS; s++) {
            _refund(id, v, s);
        }
    }

    function _refund(uint256 id, Invoice storage v, uint256 s) private {
        if (v.quotedAt[s] == 0) return;
        Quote storage q = _quotes[id][s];
        q.refund = _push(v.lenders[s], q.funded);
    }

    function _slotOf(Invoice storage v, address who) private view returns (uint256) {
        for (uint256 s; s < SLOTS; s++) {
            if (v.lenders[s] == who) return s;
        }
        revert Unauthorized();
    }

    function _push(address to, euint64 amount) private returns (euint64 moved) {
        FHE.allowTransient(amount, address(usd));
        moved = usd.confidentialTransfer(to, amount);
        FHE.allowThis(moved);
        FHE.allow(moved, to);
    }
}
