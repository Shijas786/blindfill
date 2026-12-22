// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {IACL} from "@fhevm/forge/interfaces/IACL.sol";
import {
    FHE, ebool, euint8, euint64, euint128, externalEuint64, externalEuint128
} from "@fhevm/solidity/lib/FHE.sol";
import {FheType} from "@fhevm/solidity/lib/FheType.sol";
import {BlindFill, IConfidentialToken} from "../src/BlindFill.sol";
import {ConfidentialTokenDouble} from "./ConfidentialTokenDouble.sol";

contract BlindFillTest is TestFhevm {
    ConfidentialTokenDouble usd;
    BlindFill fill;

    address supplier = makeAddr("supplier");
    address customer = makeAddr("customer");
    address l1 = makeAddr("lender1");
    address l2 = makeAddr("lender2");
    address l3 = makeAddr("lender3");
    address outsider = makeAddr("outsider");
    address[] everyone;

    uint128 constant PRINT = 0xA11CE_0000_1111_2222_3333;
    uint64 constant AMOUNT = 48_000e6;
    uint64 constant MAX_FEE = 1_200e6;
    uint64 constant START = 100_000e6;
    uint48 constant WINDOW = 1 hours;

    function setUp() public override {
        super.setUp();
        usd = new ConfidentialTokenDouble("Test cUSDC", "cUSDC");
        fill = new BlindFill(IConfidentialToken(address(usd)));
        everyone = [supplier, customer, l1, l2, l3, outsider, address(fill)];
        _fund(customer, START);
        _fund(l1, START);
        _fund(l2, START);
        _fund(l3, START);
    }

    // ---------------------------------------------------------------- helpers

    function _fund(address who, uint64 amount) private {
        vm.startPrank(who);
        usd.faucet(amount);
        usd.setOperator(address(fill), type(uint48).max);
        vm.stopPrank();
    }

    function _lenders() private view returns (address[3] memory) {
        return [l1, l2, l3];
    }

    function _terms(uint128 print, uint64 amount, uint64 maxFee) private returns (EncryptedInput memory) {
        return encryptValues(
            abi.encode(FheType.Uint128, print, FheType.Uint64, amount, FheType.Uint64, maxFee),
            address(fill),
            supplier
        );
    }

    function _submit(uint128 print, uint64 amount, uint64 maxFee) private returns (uint256 id) {
        return _submitTo(_lenders(), print, amount, maxFee);
    }

    function _submitTo(address[3] memory lenders, uint128 print, uint64 amount, uint64 maxFee)
        private
        returns (uint256 id)
    {
        EncryptedInput memory e = _terms(print, amount, maxFee);
        vm.prank(supplier);
        id = fill.submit(
            customer,
            lenders,
            WINDOW,
            e.externalEuint128At(0),
            e.externalEuint64At(1),
            e.externalEuint64At(2),
            e.inputProof()
        );
    }

    function _confirm(uint256 id, uint128 print, uint64 amount) private {
        _confirmAs(customer, id, print, amount);
    }

    function _confirmAs(address who, uint256 id, uint128 print, uint64 amount) private {
        EncryptedInput memory e =
            encryptValues(abi.encode(FheType.Uint128, print, FheType.Uint64, amount), address(fill), who);
        vm.prank(who);
        fill.confirm(id, e.externalEuint128At(0), e.externalEuint64At(1), e.inputProof());
    }

    function _decide(uint256 id) private returns (uint8 accepted) {
        bytes memory proof;
        (accepted, proof) = decryptPublicWithSignatures(fill.invoice(id).check);
        fill.decide(id, accepted, proof);
    }

    function _accepted(uint128 print) private returns (uint256 id) {
        id = _submit(print, AMOUNT, MAX_FEE);
        _confirm(id, print, AMOUNT);
        assertEq(_decide(id), 1);
    }

    function _quote(uint256 id, address lender, uint64 fee) private {
        (externalEuint64 h, bytes memory p) = encryptUint64(fee, address(fill), lender);
        vm.prank(lender);
        fill.quote(id, h, p);
    }

    function _settle(uint256 id) private returns (uint8 winner) {
        bytes memory proof;
        (winner, proof) = decryptPublicWithSignatures(fill.invoice(id).result);
        fill.settle(id, winner, proof);
    }

    function _round(uint64 f1, uint64 f2, uint64 f3) private returns (uint256 id, uint8 winner) {
        id = _accepted(PRINT);
        _quote(id, l1, f1);
        _quote(id, l2, f2);
        _quote(id, l3, f3);
        fill.close(id);
        winner = _settle(id);
    }

    function _finish(uint256 id) private returns (uint8 cleared) {
        bytes memory proof;
        (cleared, proof) = decryptPublicWithSignatures(fill.invoice(id).cleared);
        fill.finishRepayment(id, cleared, proof);
    }

    function _bal(address who) private returns (uint64) {
        euint64 handle = usd.confidentialBalanceOf(who);
        return FHE.isInitialized(handle) ? plaintextOf(handle) : 0;
    }

    function _stage(uint256 id) private view returns (uint8) {
        return uint8(fill.invoice(id).stage);
    }

    function _assertConserved() private {
        uint256 sum;
        for (uint256 i; i < everyone.length; i++) {
            sum += _bal(everyone[i]);
        }
        assertEq(sum, usd.totalSupply(), "supply conserved");
        assertEq(_bal(address(fill)), 0, "nothing left in escrow");
    }

    function _assertUntouched() private {
        assertEq(_bal(supplier), 0);
        assertEq(_bal(customer), START);
        assertEq(_bal(l1), START);
        assertEq(_bal(l2), START);
        assertEq(_bal(l3), START);
        _assertConserved();
    }

    function read(euint64 handle, string calldata who) external returns (uint64) {
        return decrypt(handle, address(fill), who);
    }

    function _denied(euint64 handle, string memory who) private {
        vm.expectRevert();
        this.read(handle, who);
    }

    // -------------------------------------------------------- honest invoice

    function testCheapestLenderPaysTheSupplier() public {
        (uint256 id, uint8 winner) = _round(900e6, 610e6, 750e6);
        assertEq(winner, 2);
        assertEq(_stage(id), uint8(BlindFill.Stage.Funded));
        assertEq(_bal(supplier), AMOUNT - 610e6);
        assertEq(_bal(l2), START - AMOUNT + 610e6);
        assertEq(_bal(l1), START);
        assertEq(_bal(l3), START);
        _assertConserved();

        BlindFill.Invoice memory v = fill.invoice(id);
        assertEq(decrypt(v.fee, address(fill), "supplier"), 610e6);
        assertEq(decrypt(v.fee, address(fill), "lender2"), 610e6);
        assertEq(decrypt(v.advance, address(fill), "supplier"), AMOUNT - 610e6);
        assertEq(decrypt(fill.quoteOf(id, 1).refund, address(fill), "lender1"), AMOUNT);
    }

    function testRepaymentPaysTheLenderAndReleasesThePledge() public {
        (uint256 id,) = _round(900e6, 610e6, 750e6);
        assertEq(fill.openPledges(customer), 1);

        vm.expectRevert(BlindFill.Unauthorized.selector);
        fill.repay(id);
        vm.prank(customer);
        fill.repay(id);
        assertEq(fill.openPledges(customer), 1, "held until payment is proven");
        assertEq(_finish(id), 1);

        assertEq(_stage(id), uint8(BlindFill.Stage.Repaid));
        assertEq(fill.openPledges(customer), 0);
        assertEq(_bal(customer), START - AMOUNT);
        assertEq(_bal(l2), START + 610e6);
        _assertConserved();

        _accepted(PRINT);
    }

    function testShortRepaymentKeepsThePledge() public {
        (uint256 id,) = _round(900e6, 610e6, 750e6);
        (externalEuint64 h, bytes memory p) = encryptUint64(START - 1, address(usd), customer);
        vm.prank(customer);
        usd.confidentialTransfer(outsider, h, p);

        vm.prank(customer);
        fill.repay(id);
        assertEq(_finish(id), 0);
        assertEq(_stage(id), uint8(BlindFill.Stage.Funded));
        assertEq(fill.openPledges(customer), 1);
        assertEq(_bal(l2), START - AMOUNT + 610e6);

        _fund(customer, AMOUNT);
        vm.prank(customer);
        fill.repay(id);
        assertEq(_finish(id), 1);
        assertEq(_bal(l2), START + 610e6);
    }

    function testOnlyTheWinningLenderCanReleaseThePledge() public {
        (uint256 id,) = _round(900e6, 610e6, 750e6);
        vm.prank(supplier);
        vm.expectRevert(BlindFill.Unauthorized.selector);
        fill.releasePledge(id);
        vm.prank(l1);
        vm.expectRevert(BlindFill.Unauthorized.selector);
        fill.releasePledge(id);
        vm.prank(l2);
        fill.releasePledge(id);
        assertEq(_stage(id), uint8(BlindFill.Stage.Released));
        assertEq(fill.openPledges(customer), 0);
        vm.prank(customer);
        vm.expectRevert(BlindFill.WrongStage.selector);
        fill.repay(id);
    }

    // ------------------------------------------------------- refused invoices

    function _refused(uint128 a, uint64 x, uint128 b, uint64 y, uint8 reason) private {
        uint256 before = fill.openPledges(customer);
        uint256 id = _submit(a, x, MAX_FEE);
        _confirm(id, b, y);
        assertEq(_decide(id), 0);
        assertEq(_stage(id), uint8(BlindFill.Stage.Refused));
        assertEq(plaintextOf(fill.invoice(id).reason), reason);
        assertEq(fill.openPledges(customer), before, "no reservation left behind");
        _denied(fill.invoice(id).amount, "lender1");
        (externalEuint64 h, bytes memory p) = encryptUint64(1, address(fill), l1);
        vm.prank(l1);
        vm.expectRevert(BlindFill.WrongStage.selector);
        fill.quote(id, h, p);
    }

    function testInflatedInvoiceIsRefused() public {
        _refused(PRINT, AMOUNT * 10, PRINT, AMOUNT, 1);
        _assertUntouched();
    }

    function testInventedInvoiceIsRefused() public {
        _refused(PRINT, AMOUNT, PRINT + 1, AMOUNT, 1);
    }

    function testEmptyInvoiceIsRefused() public {
        _refused(PRINT, 0, PRINT, 0, 1);
        _refused(0, AMOUNT, 0, AMOUNT, 1);
    }

    function testSameInvoiceToOtherLendersIsRefused() public {
        _round(900e6, 610e6, 750e6);
        address[3] memory others = [makeAddr("lender4"), makeAddr("lender5"), makeAddr("lender6")];
        uint256 id = _submitTo(others, PRINT, AMOUNT, MAX_FEE);
        _confirm(id, PRINT, AMOUNT);
        assertEq(_decide(id), 0);
        assertEq(plaintextOf(fill.invoice(id).reason), 2);
        assertEq(fill.openPledges(customer), 1);
        _denied(fill.invoice(1).fee, "lender4");
    }

    function testInvoiceIsReservedWhileQuotesAreOpen() public {
        _accepted(PRINT);
        _refused(PRINT, AMOUNT, PRINT, AMOUNT, 2);
        // Another invoice from the same customer is unaffected.
        _accepted(PRINT + 1);
    }

    function testRacingConfirmationsAcceptOnlyOne() public {
        uint256 a = _submit(PRINT, AMOUNT, MAX_FEE);
        uint256 b = _submit(PRINT, AMOUNT, MAX_FEE);
        _confirm(a, PRINT, AMOUNT);
        _confirm(b, PRINT, AMOUNT);
        assertEq(_decide(b), 0);
        assertEq(_decide(a), 1);
    }

    function testAnotherCustomerCannotProbeOrBlock() public {
        address rival = makeAddr("rival");
        EncryptedInput memory e = encryptValues(
            abi.encode(FheType.Uint128, PRINT, FheType.Uint64, AMOUNT, FheType.Uint64, MAX_FEE),
            address(fill),
            outsider
        );
        vm.prank(outsider);
        uint256 id = fill.submit(
            rival,
            _lenders(),
            WINDOW,
            e.externalEuint128At(0),
            e.externalEuint64At(1),
            e.externalEuint64At(2),
            e.inputProof()
        );
        _confirmAs(rival, id, PRINT, AMOUNT);
        assertEq(_decide(id), 1);
        _accepted(PRINT);
    }

    function testOnlyTheCustomerConfirms() public {
        uint256 id = _submit(PRINT, AMOUNT, MAX_FEE);
        EncryptedInput memory e =
            encryptValues(abi.encode(FheType.Uint128, PRINT, FheType.Uint64, AMOUNT), address(fill), supplier);
        externalEuint128 f = e.externalEuint128At(0);
        externalEuint64 a = e.externalEuint64At(1);
        bytes memory p = e.inputProof();
        vm.prank(supplier);
        vm.expectRevert(BlindFill.Unauthorized.selector);
        fill.confirm(id, f, a, p);
        // The customer cannot wave through the supplier's own handles without reading them.
        BlindFill.Invoice memory v = fill.invoice(id);
        vm.prank(customer);
        vm.expectRevert();
        fill.confirm(
            id,
            externalEuint128.wrap(euint128.unwrap(v.fingerprint)),
            externalEuint64.wrap(euint64.unwrap(v.amount)),
            ""
        );
    }

    // ---------------------------------------------------------- lender quotes

    function testNoQuoteAtOrUnderTheLimit() public {
        (uint256 id, uint8 winner) = _round(1_300e6, 1_201e6, 1_500e6);
        assertEq(winner, 0);
        assertEq(_stage(id), uint8(BlindFill.Stage.NoQuote));
        assertEq(fill.openPledges(customer), 0);
        _assertUntouched();
        _denied(fill.invoice(id).fee, "supplier");
    }

    function testFeeEqualToTheLimitWins() public {
        (, uint8 winner) = _round(1_300e6, 1_500e6, MAX_FEE);
        assertEq(winner, 3);
        _assertConserved();
    }

    function testTiesKeepTheLowerSlot() public {
        (, uint8 winner) = _round(700e6, 610e6, 610e6);
        assertEq(winner, 2);
        _assertConserved();
    }

    function testFeeCannotExceedTheAmount() public {
        uint256 id = _submit(PRINT, AMOUNT, type(uint64).max);
        _confirm(id, PRINT, AMOUNT);
        _decide(id);
        _quote(id, l1, AMOUNT + 1);
        _quote(id, l2, type(uint64).max);
        _quote(id, l3, AMOUNT + 5);
        fill.close(id);
        assertEq(_settle(id), 0);
        _assertUntouched();
    }

    function testUnderfundedLenderCannotWin() public {
        address poor = makeAddr("poor");
        everyone.push(poor);
        _fund(poor, AMOUNT - 1);
        uint256 id = _submitTo([l1, poor, l3], PRINT, AMOUNT, MAX_FEE);
        _confirm(id, PRINT, AMOUNT);
        _decide(id);
        _quote(id, l1, 900e6);
        _quote(id, poor, 1);
        _quote(id, l3, 800e6);
        fill.close(id);
        assertEq(_settle(id), 3);
        assertEq(_bal(poor), AMOUNT - 1);
        _assertConserved();
    }

    function testMissingLenderAfterTheDeadline() public {
        uint256 id = _accepted(PRINT);
        _quote(id, l3, 800e6);
        vm.expectRevert(BlindFill.TooEarly.selector);
        fill.close(id);
        vm.warp(fill.invoice(id).quoteDeadline);
        (externalEuint64 h, bytes memory p) = encryptUint64(1, address(fill), l1);
        vm.prank(l1);
        vm.expectRevert(BlindFill.LateQuote.selector);
        fill.quote(id, h, p);
        fill.close(id);
        assertEq(_settle(id), 3);
        _assertConserved();
    }

    function testQuoteGuards() public {
        uint256 id = _accepted(PRINT);
        _quote(id, l2, 700e6);
        externalEuint64 rival = externalEuint64.wrap(euint64.unwrap(fill.quoteOf(id, 2).fee));
        vm.prank(l1);
        vm.expectRevert();
        fill.quote(id, rival, "");

        (externalEuint64 h, bytes memory p) = encryptUint64(1, address(fill), l2);
        vm.prank(l1);
        vm.expectRevert();
        fill.quote(id, h, p);
        vm.prank(l2);
        vm.expectRevert(BlindFill.AlreadyQuoted.selector);
        fill.quote(id, h, p);
        (h, p) = encryptUint64(1, address(fill), outsider);
        vm.prank(outsider);
        vm.expectRevert(BlindFill.Unauthorized.selector);
        fill.quote(id, h, p);

        vm.prank(l1);
        usd.setOperator(address(fill), 0);
        (h, p) = encryptUint64(1, address(fill), l1);
        vm.prank(l1);
        vm.expectRevert(ConfidentialTokenDouble.NotOperator.selector);
        fill.quote(id, h, p);
    }

    // ---------------------------------------------------------------- privacy

    function testLendersReadTheAmountOnlyAfterItIsAccepted() public {
        uint256 id = _submit(PRINT, AMOUNT, MAX_FEE);
        _denied(fill.invoice(id).amount, "lender1");
        _denied(fill.invoice(id).amount, "customer");
        _confirm(id, PRINT, AMOUNT);
        _denied(fill.invoice(id).amount, "lender1");
        _decide(id);
        assertEq(decrypt(fill.invoice(id).amount, address(fill), "lender1"), AMOUNT);
        _denied(fill.invoice(id).amount, "outsider");
    }

    function testOnlyNamedPartiesReadFees() public {
        (uint256 id,) = _round(900e6, 610e6, 750e6);
        BlindFill.Invoice memory v = fill.invoice(id);
        euint64 losing = fill.quoteOf(id, 1).fee;
        _denied(losing, "supplier");
        _denied(losing, "lender2");
        _denied(losing, "customer");
        _denied(v.fee, "lender1");
        _denied(v.fee, "customer");
        _denied(v.fee, "outsider");
        _denied(v.limit, "lender2");
        _denied(v.limit, "customer");
        assertEq(decrypt(losing, address(fill), "lender1"), 900e6);
        assertEq(decrypt(v.limit, address(fill), "supplier"), MAX_FEE);
    }

    function testOnlyResultsArePublic() public {
        (uint256 id,) = _round(900e6, 610e6, 750e6);
        IACL acl = IACL(getCoprocessorConfig(address(fill)).ACLAddress);
        BlindFill.Invoice memory v = fill.invoice(id);
        assertTrue(acl.isAllowedForDecryption(euint8.unwrap(v.check)));
        assertTrue(acl.isAllowedForDecryption(euint8.unwrap(v.result)));
        assertFalse(acl.isAllowedForDecryption(euint8.unwrap(v.reason)));
        assertFalse(acl.isAllowedForDecryption(euint128.unwrap(v.fingerprint)));
        assertFalse(acl.isAllowedForDecryption(euint64.unwrap(v.amount)));
        assertFalse(acl.isAllowedForDecryption(euint64.unwrap(v.limit)));
        assertFalse(acl.isAllowedForDecryption(euint64.unwrap(v.fee)));
        assertFalse(acl.isAllowedForDecryption(euint64.unwrap(v.advance)));
        for (uint8 s = 1; s <= 3; s++) {
            BlindFill.Quote memory q = fill.quoteOf(id, s);
            assertFalse(acl.isAllowedForDecryption(euint64.unwrap(q.fee)));
            assertFalse(acl.isAllowedForDecryption(euint64.unwrap(q.funded)));
            assertFalse(acl.isAllowedForDecryption(ebool.unwrap(q.eligible)));
        }
    }

    function testAuditorReadsOneFundedInvoice() public {
        (uint256 id,) = _round(900e6, 610e6, 750e6);
        address auditor = makeAddr("auditor");
        BlindFill.Invoice memory v = fill.invoice(id);
        _denied(v.fee, "auditor");
        vm.prank(outsider);
        vm.expectRevert(BlindFill.Unauthorized.selector);
        fill.addAuditor(id, auditor);
        vm.prank(supplier);
        fill.addAuditor(id, auditor);
        assertTrue(fill.isAuditor(id, auditor));
        assertEq(decrypt(v.amount, address(fill), "auditor"), AMOUNT);
        assertEq(decrypt(v.fee, address(fill), "auditor"), 610e6);
        assertEq(decrypt(v.advance, address(fill), "auditor"), AMOUNT - 610e6);
        _denied(v.limit, "auditor");
        _denied(fill.quoteOf(id, 1).fee, "auditor");

        uint256 open = _accepted(PRINT + 1);
        vm.prank(supplier);
        vm.expectRevert(BlindFill.WrongStage.selector);
        fill.addAuditor(open, auditor);
    }

    // ----------------------------------------------------- proofs and timeouts

    function testForgedAndStaleProofsAreRejected() public {
        uint256 a = _submit(PRINT, AMOUNT * 10, MAX_FEE);
        _confirm(a, PRINT, AMOUNT);
        (uint8 no, bytes memory noProof) = decryptPublicWithSignatures(fill.invoice(a).check);
        assertEq(no, 0);
        vm.expectRevert();
        fill.decide(a, 1, noProof);
        vm.expectRevert(BlindFill.InvalidResult.selector);
        fill.decide(a, 2, noProof);
        fill.decide(a, 0, noProof);
        vm.expectRevert(BlindFill.WrongStage.selector);
        fill.decide(a, 0, noProof);

        uint256 b = _submit(PRINT, AMOUNT, MAX_FEE);
        _confirm(b, PRINT, AMOUNT);
        vm.expectRevert();
        fill.decide(b, 0, noProof);
        _decide(b);
        _quote(b, l1, 900e6);
        _quote(b, l2, 610e6);
        _quote(b, l3, 750e6);
        fill.close(b);
        (uint8 winner, bytes memory proof) = decryptPublicWithSignatures(fill.invoice(b).result);
        vm.expectRevert();
        fill.settle(b, 1, proof);
        vm.expectRevert(BlindFill.InvalidResult.selector);
        fill.settle(b, 4, proof);
        fill.settle(b, winner, proof);
        vm.expectRevert(BlindFill.WrongStage.selector);
        fill.settle(b, winner, proof);
    }

    function testExpireRefundsAndFreesThePledge() public {
        uint256 id = _accepted(PRINT);
        vm.expectRevert(BlindFill.WrongStage.selector);
        fill.expire(id);
        _quote(id, l1, 900e6);
        _quote(id, l2, 610e6);
        _quote(id, l3, 750e6);
        fill.close(id);
        vm.expectRevert(BlindFill.TooEarly.selector);
        fill.expire(id);
        vm.warp(block.timestamp + fill.GRACE());
        fill.expire(id);
        assertEq(fill.openPledges(customer), 0);
        _assertUntouched();
    }

    function testSubmitValidation() public {
        EncryptedInput memory e = _terms(PRINT, AMOUNT, MAX_FEE);
        externalEuint128 f = e.externalEuint128At(0);
        externalEuint64 a = e.externalEuint64At(1);
        externalEuint64 m = e.externalEuint64At(2);
        bytes memory p = e.inputProof();
        address[3][5] memory bad = [
            [l1, l1, l3], [l1, supplier, l3], [l1, customer, l3], [l1, address(0), l3], [l1, address(usd), l3]
        ];
        vm.startPrank(supplier);
        for (uint256 i; i < bad.length; i++) {
            vm.expectRevert(BlindFill.InvalidTerms.selector);
            fill.submit(customer, bad[i], WINDOW, f, a, m, p);
        }
        vm.expectRevert(BlindFill.InvalidTerms.selector);
        fill.submit(supplier, _lenders(), WINDOW, f, a, m, p);
        vm.expectRevert(BlindFill.InvalidTerms.selector);
        fill.submit(customer, _lenders(), 59, f, a, m, p);
        vm.expectRevert(BlindFill.InvalidTerms.selector);
        fill.submit(customer, _lenders(), 8 days, f, a, m, p);
        vm.expectRevert(BlindFill.InvalidTerms.selector);
        fill.submit(customer, _lenders(), WINDOW, f, a, m, "");
        assertEq(fill.submit(customer, _lenders(), WINDOW, f, a, m, p), 1);
        vm.stopPrank();
    }

    // ------------------------------------------------------------- HCU budget

    function testEachTransactionFitsHcuLimits() public {
        EncryptedInput memory e = _terms(PRINT, AMOUNT, MAX_FEE);
        externalEuint128 f = e.externalEuint128At(0);
        externalEuint64 a = e.externalEuint64At(1);
        externalEuint64 m = e.externalEuint64At(2);
        bytes memory p = e.inputProof();
        resetHCU();
        vm.prank(supplier);
        uint256 id = fill.submit(customer, _lenders(), WINDOW, f, a, m, p);
        _checkHcu("submit");
        _confirm(id, PRINT, AMOUNT);
        _decide(id);
        address[3] memory ls = _lenders();
        for (uint256 i; i < 3; i++) {
            (externalEuint64 h, bytes memory q) = encryptUint64(uint64(700e6 + i), address(fill), ls[i]);
            resetHCU();
            vm.prank(ls[i]);
            fill.quote(id, h, q);
            _checkHcu("quote");
        }
        resetHCU();
        fill.close(id);
        _checkHcu("close");
        (uint8 winner, bytes memory proof) = decryptPublicWithSignatures(fill.invoice(id).result);
        resetHCU();
        fill.settle(id, winner, proof);
        _checkHcu("settle");
        resetHCU();
        vm.prank(customer);
        fill.repay(id);
        _checkHcu("repay");
    }

    function testFullRegistryFitsOneTransaction() public {
        disableHCULimits();
        uint256 max = fill.MAX_PLEDGES();
        for (uint256 i = 1; i < max; i++) {
            uint256 id = _submit(PRINT + uint128(i), AMOUNT, MAX_FEE);
            _confirm(id, PRINT + uint128(i), AMOUNT);
        }
        uint256 last = _submit(PRINT + 1, AMOUNT, MAX_FEE);
        EncryptedInput memory e =
            encryptValues(abi.encode(FheType.Uint128, PRINT + 1, FheType.Uint64, AMOUNT), address(fill), customer);
        externalEuint128 f = e.externalEuint128At(0);
        externalEuint64 a = e.externalEuint64At(1);
        bytes memory p = e.inputProof();
        resetHCU();
        vm.prank(customer);
        uint256 g = gasleft();
        fill.confirm(last, f, a, p);
        emit log_named_uint("confirm against 63 pledges, EVM gas", g - gasleft());
        _checkHcu("confirm against 63 pledges");
        assertEq(plaintextOf(fill.invoice(last).reason), 2);

        uint256 over = _submit(PRINT + 99, AMOUNT, MAX_FEE);
        e = encryptValues(abi.encode(FheType.Uint128, PRINT + 99, FheType.Uint64, AMOUNT), address(fill), customer);
        f = e.externalEuint128At(0);
        a = e.externalEuint64At(1);
        p = e.inputProof();
        vm.prank(customer);
        vm.expectRevert(BlindFill.RegistryFull.selector);
        fill.confirm(over, f, a, p);
        // A refusal gives its slot back.
        _decide(last);
        _confirm(over, PRINT + 99, AMOUNT);
        assertEq(_decide(over), 1);
    }

    function _checkHcu(string memory label) private {
        FhevmHCUMeter memory hcu = lastHCU();
        emit log_named_uint(string.concat(label, " tx HCU"), hcu.transaction);
        emit log_named_uint(string.concat(label, " depth HCU"), hcu.maxHandle);
        assertLt(hcu.transaction, 20_000_000);
        assertLt(hcu.maxHandle, 5_000_000);
    }
}
