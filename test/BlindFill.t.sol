// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {IACL} from "@fhevm/forge/interfaces/IACL.sol";
import {FHE, ebool, euint8, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {BlindFill, IConfidentialLedger} from "../src/BlindFill.sol";
import {DemoConfidentialToken} from "../src/DemoConfidentialToken.sol";

contract BlindFillTest is TestFhevm {
    DemoConfidentialToken eur;
    DemoConfidentialToken usd;
    BlindFill fill;

    address merchant = makeAddr("merchant");
    address d1 = makeAddr("dealer1");
    address d2 = makeAddr("dealer2");
    address d3 = makeAddr("dealer3");
    address outsider = makeAddr("outsider");
    address[] everyone;

    uint64 constant LOT = 10_000;
    uint64 constant MERCHANT_USD = 20_000;
    uint48 constant WINDOW = 1 hours;

    function setUp() public override {
        super.setUp();
        eur = new DemoConfidentialToken("Mock EUR", "mEUR");
        usd = new DemoConfidentialToken("Mock USD", "mUSD");
        fill = new BlindFill(IConfidentialLedger(address(eur)), IConfidentialLedger(address(usd)));
        everyone = [merchant, d1, d2, d3, outsider, address(fill)];
        _fund(usd, merchant, MERCHANT_USD);
        _fund(eur, d1, LOT);
        _fund(eur, d2, LOT);
        _fund(eur, d3, LOT);
    }

    // ---------------------------------------------------------------- helpers

    function _fund(DemoConfidentialToken token, address who, uint64 amount) private {
        vm.startPrank(who);
        token.faucet(amount);
        token.setOperator(address(fill), type(uint48).max);
        vm.stopPrank();
    }

    function _dealers() private view returns (address[3] memory) {
        return [d1, d2, d3];
    }

    function _open(uint64 maxPrice) private returns (uint256 id) {
        (externalEuint64 h, bytes memory p) = encryptUint64(maxPrice, address(fill), merchant);
        vm.prank(merchant);
        id = fill.open(_dealers(), uint48(block.timestamp + WINDOW), h, p);
    }

    function _bid(uint256 id, address dealer, uint64 ask) private {
        (externalEuint64 h, bytes memory p) = encryptUint64(ask, address(fill), dealer);
        vm.prank(dealer);
        fill.bid(id, h, p);
    }

    function _settle(uint256 id) private returns (uint8 winner) {
        bytes memory proof;
        (winner, proof) = decryptPublicWithSignatures(fill.order(id).result);
        fill.settle(id, winner, proof);
    }

    function _round(uint64 maxPrice, uint64 a1, uint64 a2, uint64 a3) private returns (uint256 id, uint8 winner) {
        id = _open(maxPrice);
        _bid(id, d1, a1);
        _bid(id, d2, a2);
        _bid(id, d3, a3);
        fill.close(id);
        winner = _settle(id);
    }

    function _bal(DemoConfidentialToken token, address who) private returns (uint64) {
        euint64 handle = token.confidentialBalanceOf(who);
        return FHE.isInitialized(handle) ? plaintextOf(handle) : 0;
    }

    function _assertConserved() private {
        DemoConfidentialToken[2] memory tokens = [eur, usd];
        for (uint256 t; t < 2; t++) {
            uint256 sum;
            for (uint256 i; i < everyone.length; i++) {
                sum += _bal(tokens[t], everyone[i]);
            }
            assertEq(sum, tokens[t].totalSupply(), "supply conserved");
        }
        assertEq(_bal(eur, address(fill)), 0, "no EUR left in escrow");
        assertEq(_bal(usd, address(fill)), 0, "no USD left in escrow");
    }

    function _assertUntouched() private {
        assertEq(_bal(usd, merchant), MERCHANT_USD);
        assertEq(_bal(eur, merchant), 0);
        assertEq(_bal(eur, d1), LOT);
        assertEq(_bal(eur, d2), LOT);
        assertEq(_bal(eur, d3), LOT);
        _assertConserved();
    }

    function read(euint64 handle, address contractAddress, string calldata who) external returns (uint64) {
        return decrypt(handle, contractAddress, who);
    }

    function _denied(euint64 handle, string memory who) private {
        vm.expectRevert();
        this.read(handle, address(fill), who);
    }

    // ------------------------------------------------------------- settlement

    function testFillPaysLowestEligibleAndRefundsLosers() public {
        (uint256 id, uint8 winner) = _round(10_900, 10_850, 10_790, 10_820);
        assertEq(winner, 2);
        BlindFill.Order memory o = fill.order(id);
        assertEq(uint8(o.stage), uint8(BlindFill.Stage.Filled));
        assertEq(o.winner, 2);

        assertEq(_bal(eur, merchant), LOT);
        assertEq(_bal(usd, merchant), MERCHANT_USD - 10_790);
        assertEq(_bal(usd, d2), 10_790);
        assertEq(_bal(eur, d2), 0);
        assertEq(_bal(eur, d1), LOT);
        assertEq(_bal(eur, d3), LOT);
        _assertConserved();

        // Private receipts.
        assertEq(decrypt(o.price, address(fill), "merchant"), 10_790);
        assertEq(decrypt(o.change, address(fill), "merchant"), 110);
        assertEq(decrypt(o.delivered, address(fill), "merchant"), LOT);
        assertEq(decrypt(o.paid, address(fill), "dealer2"), 10_790);
        assertEq(decrypt(o.price, address(fill), "dealer2"), 10_790);
        assertEq(decrypt(fill.quote(id, 1).refund, address(fill), "dealer1"), LOT);
        assertEq(decrypt(fill.quote(id, 3).refund, address(fill), "dealer3"), LOT);
    }

    function testNoFillWhenEveryAskIsAboveCap() public {
        (uint256 id, uint8 winner) = _round(10_500, 10_850, 10_790, 10_501);
        assertEq(winner, 0);
        assertEq(uint8(fill.order(id).stage), uint8(BlindFill.Stage.NoFill));
        _assertUntouched();
        assertEq(decrypt(fill.order(id).change, address(fill), "merchant"), 10_500);
    }

    function testAskEqualToCapIsEligible() public {
        (, uint8 winner) = _round(10_500, 10_600, 10_700, 10_500);
        assertEq(winner, 3);
        _assertConserved();
    }

    function testZeroAskIsIneligible() public {
        (, uint8 winner) = _round(10_900, 0, 10_800, 10_850);
        assertEq(winner, 2);
        _assertConserved();
    }

    // -------------------------------------------------------------------- ties

    function testTieBetweenLaterSlotsKeepsLowerSlot() public {
        (, uint8 winner) = _round(10_900, 10_850, 10_790, 10_790);
        assertEq(winner, 2);
        assertEq(_bal(usd, d2), 10_790);
        assertEq(_bal(eur, d3), LOT);
        _assertConserved();
    }

    function testTieAcrossFirstAndLastKeepsSlotOne() public {
        (, uint8 winner) = _round(10_900, 10_700, 10_800, 10_700);
        assertEq(winner, 1);
        _assertConserved();
    }

    function testThreeWayTieKeepsSlotOne() public {
        (, uint8 winner) = _round(10_900, 10_750, 10_750, 10_750);
        assertEq(winner, 1);
        _assertConserved();
    }

    // ------------------------------------------------------ permission bounds

    function testOnlyAllowedPartiesReadPrices() public {
        (uint256 id,) = _round(10_900, 10_850, 10_790, 10_820);
        BlindFill.Order memory o = fill.order(id);
        euint64 lose1 = fill.quote(id, 1).ask;
        euint64 lose3 = fill.quote(id, 3).ask;

        // The merchant (buyer) never gets losing asks.
        _denied(lose1, "merchant");
        _denied(lose3, "merchant");
        // Dealers cannot read each other.
        _denied(lose1, "dealer2");
        _denied(lose1, "dealer3");
        _denied(fill.quote(id, 2).ask, "dealer1");
        // Losing dealers cannot read the clearing price or the merchant's cap.
        _denied(o.price, "dealer1");
        _denied(o.maxPrice, "dealer1");
        _denied(o.maxPrice, "dealer2");
        // Outsiders read nothing.
        _denied(o.price, "outsider");
        _denied(o.maxPrice, "outsider");
        _denied(lose1, "outsider");
        // Each party can read its own input.
        assertEq(decrypt(lose1, address(fill), "dealer1"), 10_850);
        assertEq(decrypt(o.maxPrice, address(fill), "merchant"), 10_900);
    }

    function testPriceStaysPrivateOnNoFill() public {
        (uint256 id,) = _round(10_500, 10_850, 10_790, 10_600);
        _denied(fill.order(id).price, "merchant");
        _denied(fill.quote(id, 3).ask, "merchant");
    }

    function testOnlyResultIsPublic() public {
        (uint256 id,) = _round(10_900, 10_850, 10_790, 10_820);
        IACL acl = IACL(getCoprocessorConfig(address(fill)).ACLAddress);
        BlindFill.Order memory o = fill.order(id);
        assertTrue(acl.isAllowedForDecryption(euint8.unwrap(o.result)));
        assertFalse(acl.isAllowedForDecryption(euint64.unwrap(o.price)));
        assertFalse(acl.isAllowedForDecryption(euint64.unwrap(o.maxPrice)));
        assertFalse(acl.isAllowedForDecryption(euint64.unwrap(o.change)));
        for (uint8 s = 1; s <= 3; s++) {
            BlindFill.Quote memory q = fill.quote(id, s);
            assertFalse(acl.isAllowedForDecryption(euint64.unwrap(q.ask)));
            assertFalse(acl.isAllowedForDecryption(euint64.unwrap(q.funded)));
            assertFalse(acl.isAllowedForDecryption(ebool.unwrap(q.eligible)));
        }
    }

    function testUnauthorizedBidders() public {
        uint256 id = _open(10_900);
        (externalEuint64 h, bytes memory p) = encryptUint64(10_000, address(fill), outsider);
        vm.prank(outsider);
        vm.expectRevert(BlindFill.Unauthorized.selector);
        fill.bid(id, h, p);

        (h, p) = encryptUint64(10_000, address(fill), merchant);
        vm.prank(merchant);
        vm.expectRevert(BlindFill.Unauthorized.selector);
        fill.bid(id, h, p);

        // An input encrypted for another dealer cannot be replayed by dealer1.
        (h, p) = encryptUint64(10_000, address(fill), d2);
        vm.prank(d1);
        vm.expectRevert();
        fill.bid(id, h, p);
    }

    function testDealerBidsOnce() public {
        uint256 id = _open(10_900);
        _bid(id, d1, 10_800);
        (externalEuint64 h, bytes memory p) = encryptUint64(10_100, address(fill), d1);
        vm.prank(d1);
        vm.expectRevert(BlindFill.AlreadyBid.selector);
        fill.bid(id, h, p);
    }

    function testBidWithoutOperatorReverts() public {
        uint256 id = _open(10_900);
        vm.prank(d1);
        eur.setOperator(address(fill), 0);
        (externalEuint64 h, bytes memory p) = encryptUint64(10_800, address(fill), d1);
        vm.prank(d1);
        vm.expectRevert(DemoConfidentialToken.NotOperator.selector);
        fill.bid(id, h, p);
    }

    function testLedgerRejectsForeignHandles() public {
        (uint256 id,) = _round(10_900, 10_850, 10_790, 10_820);
        euint64 price = fill.order(id).price;
        vm.prank(outsider);
        vm.expectRevert(DemoConfidentialToken.HandleNotAllowed.selector);
        usd.confidentialTransfer(outsider, price);

        vm.prank(outsider);
        vm.expectRevert(DemoConfidentialToken.NotOperator.selector);
        usd.confidentialTransferFrom(merchant, outsider, price);
    }

    // ------------------------------------------------ deadlines and timeouts

    function testLateBidRejected() public {
        uint256 id = _open(10_900);
        _bid(id, d1, 10_800);
        vm.warp(fill.order(id).bidDeadline);
        (externalEuint64 h, bytes memory p) = encryptUint64(10_700, address(fill), d2);
        vm.prank(d2);
        vm.expectRevert(BlindFill.LateBid.selector);
        fill.bid(id, h, p);
    }

    function testBidAfterCloseRejected() public {
        uint256 id = _open(10_900);
        _bid(id, d1, 10_800);
        vm.warp(fill.order(id).bidDeadline);
        fill.close(id);
        (externalEuint64 h, bytes memory p) = encryptUint64(10_700, address(fill), d2);
        vm.prank(d2);
        vm.expectRevert(BlindFill.WrongStage.selector);
        fill.bid(id, h, p);
    }

    function testMissingDealerTimeout() public {
        uint256 id = _open(10_900);
        _bid(id, d1, 10_850);
        _bid(id, d3, 10_820);
        vm.expectRevert(BlindFill.TooEarly.selector);
        fill.close(id);
        vm.warp(fill.order(id).bidDeadline);
        vm.prank(outsider);
        fill.close(id);
        assertEq(fill.order(id).bids, 2);
        assertEq(_settle(id), 3);
        assertEq(_bal(eur, d2), LOT, "absent dealer untouched");
        assertEq(_bal(eur, merchant), LOT);
        assertEq(_bal(usd, d3), 10_820);
        _assertConserved();
    }

    function testNoDealersShowUp() public {
        uint256 id = _open(10_900);
        vm.warp(fill.order(id).bidDeadline);
        fill.close(id);
        assertEq(_settle(id), 0);
        _assertUntouched();
    }

    function testExpireRefundsAfterGrace() public {
        uint256 id = _open(10_900);
        _bid(id, d1, 10_850);
        _bid(id, d2, 10_790);
        _bid(id, d3, 10_820);
        fill.close(id);
        vm.expectRevert(BlindFill.TooEarly.selector);
        fill.expire(id);
        vm.warp(block.timestamp + fill.SETTLE_GRACE());
        fill.expire(id);
        assertEq(uint8(fill.order(id).stage), uint8(BlindFill.Stage.Expired));
        _assertUntouched();

        (uint8 winner, bytes memory proof) = decryptPublicWithSignatures(fill.order(id).result);
        vm.expectRevert(BlindFill.WrongStage.selector);
        fill.settle(id, winner, proof);
    }

    // ------------------------------------------------------- proof handling

    function testReplayAndStaleProofsRejected() public {
        disableHCUDepthLimit();
        (uint256 first, uint8 winner) = _round(10_900, 10_850, 10_790, 10_820);
        (, bytes memory firstProof) = decryptPublicWithSignatures(fill.order(first).result);

        // Replaying the same proof on a settled order.
        vm.expectRevert(BlindFill.WrongStage.selector);
        fill.settle(first, winner, firstProof);

        _fund(usd, merchant, MERCHANT_USD);
        _fund(eur, d1, LOT);
        _fund(eur, d2, LOT);
        _fund(eur, d3, LOT);
        uint256 second = _open(10_900);
        assertEq(second, first + 1, "fresh order id");
        _bid(second, d1, 10_700);
        _bid(second, d2, 10_790);
        _bid(second, d3, 10_820);
        vm.expectRevert(BlindFill.WrongStage.selector);
        fill.settle(second, 1, firstProof);
        fill.close(second);

        // Stale proof from another order.
        vm.expectRevert();
        fill.settle(second, winner, firstProof);
        // Valid proof with a forged value.
        (uint8 actual, bytes memory proof) = decryptPublicWithSignatures(fill.order(second).result);
        assertEq(actual, 1);
        vm.expectRevert();
        fill.settle(second, 2, proof);
        vm.expectRevert();
        fill.settle(second, 0, proof);
        vm.expectRevert(BlindFill.InvalidResult.selector);
        fill.settle(second, 4, proof);
        vm.expectRevert();
        fill.settle(second, actual, "");

        fill.settle(second, actual, proof);
        vm.expectRevert(BlindFill.WrongStage.selector);
        fill.settle(second, actual, proof);
        vm.expectRevert(BlindFill.WrongStage.selector);
        fill.expire(second);
        _assertConserved();
    }

    // ------------------------------------------------------- invalid funding

    function testUnderfundedDealerIsIneligible() public {
        address poor = makeAddr("poorDealer");
        everyone.push(poor);
        _fund(eur, poor, LOT - 1);
        (externalEuint64 h, bytes memory p) = encryptUint64(10_900, address(fill), merchant);
        vm.prank(merchant);
        uint256 id = fill.open([d1, poor, d3], uint48(block.timestamp + WINDOW), h, p);
        _bid(id, d1, 10_850);
        _bid(id, poor, 10_100);
        _bid(id, d3, 10_820);
        fill.close(id);
        assertEq(_settle(id), 3);
        assertEq(_bal(eur, poor), LOT - 1, "poor dealer keeps balance");
        assertEq(decrypt(fill.quote(id, 2).funded, address(fill), "poorDealer"), 0);
        assertEq(_bal(usd, d3), 10_820);
        _assertConserved();
    }

    function testUnderfundedMerchantCannotFill() public {
        address thin = makeAddr("thinMerchant");
        everyone.push(thin);
        _fund(usd, thin, 10_000);
        (externalEuint64 h, bytes memory p) = encryptUint64(10_900, address(fill), thin);
        vm.prank(thin);
        uint256 id = fill.open(_dealers(), uint48(block.timestamp + WINDOW), h, p);
        assertEq(decrypt(fill.order(id).budget, address(fill), "thinMerchant"), 0);
        _bid(id, d1, 10_850);
        _bid(id, d2, 10_100);
        _bid(id, d3, 10_820);
        fill.close(id);
        assertEq(_settle(id), 0);
        assertEq(_bal(usd, thin), 10_000);
        assertEq(_bal(eur, d1), LOT);
        assertEq(_bal(eur, d2), LOT);
        assertEq(_bal(eur, d3), LOT);
        _assertConserved();
    }

    // ------------------------------------------------------ terms validation

    function testOpenValidation() public {
        (externalEuint64 h, bytes memory p) = encryptUint64(10_900, address(fill), merchant);
        uint48 later = uint48(block.timestamp + WINDOW);
        vm.startPrank(merchant);
        vm.expectRevert(BlindFill.InvalidTerms.selector);
        fill.open([d1, d1, d3], later, h, p);
        vm.expectRevert(BlindFill.InvalidTerms.selector);
        fill.open([d1, merchant, d3], later, h, p);
        vm.expectRevert(BlindFill.InvalidTerms.selector);
        fill.open([d1, address(0), d3], later, h, p);
        vm.expectRevert(BlindFill.InvalidTerms.selector);
        fill.open([d1, address(usd), d3], later, h, p);
        vm.expectRevert(BlindFill.InvalidTerms.selector);
        fill.open(_dealers(), uint48(block.timestamp + 10), h, p);
        vm.expectRevert(BlindFill.InvalidTerms.selector);
        fill.open(_dealers(), uint48(block.timestamp + 8 days), h, p);
        vm.expectRevert(BlindFill.InvalidTerms.selector);
        fill.open(_dealers(), later, h, "");
        uint256 id = fill.open(_dealers(), later, h, p);
        vm.stopPrank();
        assertEq(id, 1);
        assertEq(fill.orderCount(), 1);
        vm.expectRevert(BlindFill.InvalidTerms.selector);
        fill.quote(id, 0);
        vm.expectRevert(BlindFill.WrongStage.selector);
        fill.close(99);
    }

    function testFaucetBounds() public {
        vm.expectRevert(DemoConfidentialToken.InvalidAmount.selector);
        usd.faucet(0);
        uint64 cap = usd.FAUCET_CAP();
        vm.expectRevert(DemoConfidentialToken.InvalidAmount.selector);
        usd.faucet(cap + 1);
    }

    // ------------------------------------------------------------ HCU budget

    function testEachTransactionFitsHcuLimits() public {
        (externalEuint64 h, bytes memory p) = encryptUint64(10_900, address(fill), merchant);
        resetHCU();
        vm.prank(merchant);
        uint256 id = fill.open(_dealers(), uint48(block.timestamp + WINDOW), h, p);
        _checkHcu("open");

        address[3] memory ds = _dealers();
        uint64[3] memory asks = [uint64(10_850), 10_790, 10_820];
        for (uint256 i; i < 3; i++) {
            (h, p) = encryptUint64(asks[i], address(fill), ds[i]);
            resetHCU();
            vm.prank(ds[i]);
            fill.bid(id, h, p);
            _checkHcu("bid");
        }
        resetHCU();
        fill.close(id);
        _checkHcu("close");
        (uint8 winner, bytes memory proof) = decryptPublicWithSignatures(fill.order(id).result);
        resetHCU();
        fill.settle(id, winner, proof);
        _checkHcu("settle");
    }

    function _checkHcu(string memory label) private {
        FhevmHCUMeter memory hcu = lastHCU();
        emit log_named_uint(string.concat(label, " tx HCU"), hcu.transaction);
        emit log_named_uint(string.concat(label, " depth HCU"), hcu.maxHandle);
        assertLt(hcu.transaction, 20_000_000);
        assertLt(hcu.maxHandle, 5_000_000);
    }
}
