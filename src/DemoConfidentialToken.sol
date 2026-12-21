// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @notice Test-only confidential ledger with ERC-7984-style naming. It has no
/// backing asset and no external value: anyone can mint a small public amount
/// from the faucet. Transfers are all-or-zero, so the sum of all balances
/// always equals `totalSupply`.
contract DemoConfidentialToken is ZamaBscConfig {
    uint64 public constant FAUCET_CAP = 1_000_000;
    uint8 public constant decimals = 2;

    string public name;
    string public symbol;
    uint64 public totalSupply;

    mapping(address => euint64) private _balances;
    mapping(address => mapping(address => uint48)) private _operatorUntil;

    event Minted(address indexed to, uint64 amount);
    event OperatorSet(address indexed holder, address indexed operator, uint48 until);
    event ConfidentialTransfer(address indexed from, address indexed to, euint64 moved);

    error InvalidAmount();
    error InvalidReceiver();
    error NotOperator();
    error HandleNotAllowed();

    constructor(string memory name_, string memory symbol_) {
        name = name_;
        symbol = symbol_;
    }

    function faucet(uint64 amount) external {
        if (amount == 0 || amount > FAUCET_CAP) revert InvalidAmount();
        // Bounding the public supply bounds every balance, so encrypted adds cannot wrap.
        totalSupply += amount;
        euint64 updated = FHE.add(_balanceOf(msg.sender), amount);
        _store(msg.sender, updated);
        emit Minted(msg.sender, amount);
    }

    function setOperator(address operator, uint48 until) external {
        _operatorUntil[msg.sender][operator] = until;
        emit OperatorSet(msg.sender, operator, until);
    }

    function isOperator(address holder, address spender) public view returns (bool) {
        return holder == spender || block.timestamp <= _operatorUntil[holder][spender];
    }

    function confidentialBalanceOf(address account) external view returns (euint64) {
        return _balances[account];
    }

    function confidentialTransfer(address to, externalEuint64 amount, bytes calldata proof)
        external
        returns (euint64)
    {
        return _transfer(msg.sender, to, FHE.fromExternal(amount, proof));
    }

    function confidentialTransfer(address to, euint64 amount) external returns (euint64) {
        if (!FHE.isSenderAllowed(amount)) revert HandleNotAllowed();
        return _transfer(msg.sender, to, amount);
    }

    function confidentialTransferFrom(address from, address to, euint64 amount) external returns (euint64) {
        if (!isOperator(from, msg.sender)) revert NotOperator();
        if (!FHE.isSenderAllowed(amount)) revert HandleNotAllowed();
        return _transfer(from, to, amount);
    }

    function _transfer(address from, address to, euint64 amount) private returns (euint64 moved) {
        if (to == address(0) || to == address(this)) revert InvalidReceiver();
        euint64 fromBalance = _balanceOf(from);
        moved = FHE.select(FHE.le(amount, fromBalance), amount, FHE.asEuint64(0));
        _store(from, FHE.sub(fromBalance, moved));
        _store(to, FHE.add(_balanceOf(to), moved));
        FHE.allowThis(moved);
        FHE.allow(moved, from);
        FHE.allow(moved, to);
        if (msg.sender != from && msg.sender != to) FHE.allow(moved, msg.sender);
        emit ConfidentialTransfer(from, to, moved);
    }

    function _balanceOf(address account) private returns (euint64 balance) {
        balance = _balances[account];
        if (!FHE.isInitialized(balance)) balance = FHE.asEuint64(0);
    }

    function _store(address account, euint64 value) private {
        _balances[account] = value;
        FHE.allowThis(value);
        FHE.allow(value, account);
    }
}
