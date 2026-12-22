// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {FHE, euint64, externalEuint64, externalEuint128} from "@fhevm/solidity/lib/FHE.sol";
import {FheType} from "@fhevm/solidity/lib/FheType.sol";
import {BlindFill, IConfidentialToken} from "../src/BlindFill.sol";
import {ConfidentialTokenDouble} from "./ConfidentialTokenDouble.sol";
import {TestCustomer, TestLender, TestCounterparties} from "../src/TestCounterparties.sol";

contract PlainUsdc {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

/// @dev Same wrap entry point as Zama's cUSDCMock over the test ledger.
contract WrappedUsdc is ConfidentialTokenDouble {
    PlainUsdc public immutable underlying = new PlainUsdc();

    constructor() ConfidentialTokenDouble("Wrapped", "cUSDC") {}

    function wrap(address to, uint256 amount) external returns (euint64) {
        underlying.transferFrom(msg.sender, address(this), amount);
        this.faucet(uint64(amount));
        euint64 value = FHE.asEuint64(uint64(amount));
        FHE.allowTransient(value, address(this));
        return this.confidentialTransfer(to, value);
    }
}

contract TestCounterpartiesTest is TestFhevm {
    WrappedUsdc usd;
    BlindFill fill;
    TestCounterparties desk;
    address supplier = makeAddr("supplier");

    uint128 constant PRINT = 777;
    uint64 constant AMOUNT = 48_000e6;

    function setUp() public override {
        super.setUp();
        usd = new WrappedUsdc();
        fill = new BlindFill(IConfidentialToken(address(usd)));
        desk = new TestCounterparties(fill);
    }

    function _run(uint256 panel, uint64 claimed, uint64 owed, uint64 maxFee) private returns (uint256 id, uint8 ok) {
        TestCustomer customer = desk.customer();
        EncryptedInput memory e = encryptValues(
            abi.encode(FheType.Uint128, PRINT, FheType.Uint64, claimed, FheType.Uint64, maxFee), address(fill), supplier
        );
        address[3] memory lenders = desk.lenders(panel);
        vm.prank(supplier);
        id = fill.submit(
            address(customer),
            lenders,
            1 hours,
            e.externalEuint128At(0),
            e.externalEuint64At(1),
            e.externalEuint64At(2),
            e.inputProof()
        );
        e = encryptValues(abi.encode(FheType.Uint128, PRINT, FheType.Uint64, owed), address(customer), supplier);
        vm.prank(supplier);
        customer.confirm(id, e.externalEuint128At(0), e.externalEuint64At(1), e.inputProof());
        bytes memory proof;
        (ok, proof) = decryptPublicWithSignatures(fill.invoice(id).check);
        fill.decide(id, ok, proof);
    }

    function _fundInvoice(uint256 id) private returns (uint8 winner) {
        resetHCU();
        desk.quoteAndClose(id);
        FhevmHCUMeter memory hcu = lastHCU();
        emit log_named_uint("quoteAndClose tx HCU", hcu.transaction);
        emit log_named_uint("quoteAndClose depth HCU", hcu.maxHandle);
        assertLt(hcu.transaction, 20_000_000);
        assertLt(hcu.maxHandle, 5_000_000);
        bytes memory proof;
        (winner, proof) = decryptPublicWithSignatures(fill.invoice(id).result);
        fill.settle(id, winner, proof);
    }

    function testJudgeStory() public {
        (uint256 honest, uint8 ok) = _run(0, AMOUNT, AMOUNT, 1_300e6);
        assertEq(ok, 1);
        assertGt(_fundInvoice(honest), 0);
        uint64 best = type(uint64).max;
        for (uint8 s = 1; s <= 3; s++) {
            uint64 fee = plaintextOf(fill.quoteOf(honest, s).fee);
            assertGe(fee, (uint256(AMOUNT) * 655) >> 16);
            assertLt(fee, (uint256(AMOUNT) * 1679) >> 16);
            if (fee < best) best = fee;
        }
        assertEq(plaintextOf(usd.confidentialBalanceOf(supplier)), AMOUNT - best);

        (, ok) = _run(0, AMOUNT * 10, AMOUNT, 1_300e6);
        assertEq(ok, 0);
        uint256 repeat;
        (repeat, ok) = _run(1, AMOUNT, AMOUNT, 1_300e6);
        assertEq(ok, 0);
        assertEq(plaintextOf(fill.invoice(repeat).reason), 2);

        TestCustomer customer = desk.customer();
        customer.repay(honest);
        (uint8 cleared, bytes memory proof) = decryptPublicWithSignatures(fill.invoice(honest).cleared);
        assertEq(cleared, 1);
        fill.finishRepayment(honest, cleared, proof);
        (, ok) = _run(1, AMOUNT, AMOUNT, 1_300e6);
        assertEq(ok, 1);
    }

    function testTestLendersRespectTheLimit() public {
        (uint256 id,) = _run(0, AMOUNT, AMOUNT, 400e6);
        assertEq(_fundInvoice(id), 0);
    }

    function testOnlyTheSupplierDrivesTheTestCustomer() public {
        TestCustomer customer = desk.customer();
        externalEuint128 f;
        externalEuint64 a;
        vm.expectRevert(BlindFill.Unauthorized.selector);
        customer.confirm(1, f, a, "");
    }

    function testUninvitedTestLenderCannotQuote() public {
        (uint256 id,) = _run(0, AMOUNT, AMOUNT, 1_300e6);
        TestLender stranger = TestLender(desk.lenders(1)[0]);
        // It is never allowed to read the amount, so it cannot even compute a fee.
        vm.expectRevert();
        stranger.quote(id);
    }
}
