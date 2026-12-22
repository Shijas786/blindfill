// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {FHE, euint64, euint128, externalEuint64, externalEuint128} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {BlindFill} from "./BlindFill.sol";

interface ITestUsdc {
    function mint(address to, uint256 amount) external;
    function approve(address spender, uint256 amount) external returns (bool);
}

interface IConfidentialUsdc {
    function underlying() external view returns (address);
    function wrap(address to, uint256 amount) external returns (euint64);
    function setOperator(address operator, uint48 until) external;
}

/// @dev Funds a test party with Zama's public test USDC. The amount is fixed and
/// public, so it says nothing about an invoice.
abstract contract TestParty is ZamaBscConfig {
    uint256 public constant CLAIM = 1_000_000e6;

    BlindFill public immutable fill;

    constructor(BlindFill fill_) {
        fill = fill_;
        IConfidentialUsdc(address(fill_.usd())).setOperator(address(fill_), type(uint48).max);
    }

    function _claim() internal {
        IConfidentialUsdc wrapper = IConfidentialUsdc(address(fill.usd()));
        ITestUsdc token = ITestUsdc(wrapper.underlying());
        token.mint(address(this), CLAIM);
        token.approve(address(wrapper), CLAIM);
        wrapper.wrap(address(this), CLAIM);
    }
}

/// @notice Test lender that quotes by itself. It multiplies the encrypted amount by an
/// encrypted random rate, so nobody, including its deployer, ever sees a losing fee.
/// It is not an independent lender and never withdraws what it earns.
contract TestLender is TestParty {
    // Fee in 1/65536 of the amount: 1.0% plus up to 1.56% at random.
    uint64 public constant RATE_BASE = 655;
    uint64 public constant RATE_SPREAD = 1024;

    constructor(BlindFill fill_) TestParty(fill_) {}

    /// @notice Anyone may ask for this lender's quote. BlindFill rejects invoices that do not invite it.
    function quote(uint256 id) external {
        _claim();
        euint64 rate = FHE.add(FHE.randEuint64(RATE_SPREAD), RATE_BASE);
        euint64 fee = FHE.shr(FHE.mul(fill.invoice(id).amount, rate), 16);
        FHE.allowTransient(fee, address(fill));
        fill.quote(id, FHE.toExternal(fee), "");
    }
}

/// @notice Test customer. The supplier types what this customer's books say, which is
/// how one person can try an honest, an inflated or a repeated invoice.
contract TestCustomer is TestParty {
    constructor(BlindFill fill_) TestParty(fill_) {}

    /// @dev The values are encrypted for this contract and the supplier's wallet.
    function confirm(uint256 id, externalEuint128 fingerprint, externalEuint64 amount, bytes calldata proof) external {
        if (msg.sender != fill.invoice(id).supplier) revert BlindFill.Unauthorized();
        euint128 f = FHE.fromExternal(fingerprint, proof);
        euint64 a = FHE.fromExternal(amount, proof);
        FHE.allowTransient(f, address(fill));
        FHE.allowTransient(a, address(fill));
        fill.confirm(id, FHE.toExternal(f), FHE.toExternal(a), "");
    }

    /// @notice Anyone may have the test customer pay what it owes.
    function repay(uint256 id) external {
        _claim();
        fill.repay(id);
    }
}

/// @notice One test customer and two separate panels of three test lenders, so one
/// wallet can run whole invoices, including pledging one twice to different lenders.
contract TestCounterparties {
    uint256 public constant CLAIM = 1_000_000e6;

    BlindFill public immutable fill;
    TestCustomer public immutable customer;
    TestLender[6] private _lenders;

    constructor(BlindFill fill_) {
        fill = fill_;
        customer = new TestCustomer(fill_);
        for (uint256 i; i < 6; i++) {
            _lenders[i] = new TestLender(fill_);
        }
    }

    function lenders(uint256 panel) public view returns (address[3] memory list) {
        for (uint256 i; i < 3; i++) {
            list[i] = address(_lenders[panel * 3 + i]);
        }
    }

    /// @notice Test cUSDCMock for a wallet that wants to lend or repay. Fixed public amount.
    function claimUsdc() external {
        IConfidentialUsdc wrapper = IConfidentialUsdc(address(fill.usd()));
        ITestUsdc token = ITestUsdc(wrapper.underlying());
        token.mint(address(this), CLAIM);
        token.approve(address(wrapper), CLAIM);
        wrapper.wrap(msg.sender, CLAIM);
    }

    /// @notice The invited test lenders all quote, then bidding closes.
    function quoteAndClose(uint256 id) external {
        address[3] memory invited = fill.invoice(id).lenders;
        for (uint256 i; i < 3; i++) {
            TestLender(invited[i]).quote(id);
        }
        fill.close(id);
    }
}
