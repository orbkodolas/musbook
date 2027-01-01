export function createMuscoinRepository({ state, save }) {
  return {
    async getMuscoinWallet(ownerId) {
      state.muscoinWallets = state.muscoinWallets || {}
      if (!state.muscoinWallets[ownerId]) { state.muscoinWallets[ownerId] = { balance: 1000 }; save() }
      return { balance: state.muscoinWallets[ownerId].balance, transactions: (state.muscoinTransactions || []).filter(t => t.ownerId === ownerId).slice(-50).reverse() }
    },
    async spendMuscoin(ownerId, amount, kind, referenceId = null) {
      const wallet = await this.getMuscoinWallet(ownerId)
      if (wallet.balance < amount) return null
      state.muscoinWallets[ownerId].balance -= amount
      state.muscoinTransactions = state.muscoinTransactions || []
      state.muscoinTransactions.push({ id: crypto.randomUUID(), ownerId, amount: -amount, balanceAfter: state.muscoinWallets[ownerId].balance, kind, referenceId, createdAt: Date.now() })
      save()
      return { balance: state.muscoinWallets[ownerId].balance }
    },
  }
}
