# Contributing to Invoice Collector

Thank you for your interest in contributing to Invoice Collector! Before you start, please read this document carefully to understand the contribution terms.

## License Overview

Invoice Collector is **source-available**, not open source. It is released under a custom proprietary license (see [LICENSE](LICENSE)). By contributing to this project, you agree to the terms outlined below.

## Contribution Terms

By submitting a pull request or any other contribution to this repository, you agree that:

1. **Your contributions are licensed under the same proprietary terms** as the rest of the project. You retain copyright to your contributions, but you grant the project Licensor (Lucas BERGERON) an **irrevocable, worldwide, royalty-free, sublicensable, and transferable license** to use, reproduce, distribute, prepare derivative works of, and publicly display your contributions.

2. **Your contributions may be relicensed.** The Licensor reserves the right to change the project's license in the future (for example, to an open-source license). Your contributions may be included under any such future license.

3. **Contributions must stay on GitHub.** All contributions must be submitted as pull requests to the original repository on GitHub. You may not distribute modified versions of the software outside of the GitHub platform.

4. **No commercial use.** As with the rest of the project, your contributions may not be used for commercial purposes by any party other than the Licensor.

## How to Contribute

There are two ways to contribute:

- **Report bugs or request features**: [Open a new issue](https://github.com/invoice-collector/invoice-collector/issues/new/choose)
- **Submit code**: Fork the repository on GitHub, make your changes, and submit a pull request

### Development Setup

1. Clone the repo
2. Install Google Chrome
3. Create a `.env` file with [all the required variables](https://invoice-collector.com/docs/developers/environment-variables)

### Running Tests

```bash
# Manual test
npm run test.manual
npm run test.manual <collector_id>

# Automatic test
npm run test.auto <collector_id>
```

### Code Style

- Follow the existing code style in the project
- Run `npm run test.cicd.compilation` to verify TypeScript compiles
- Run `npm run test.cicd.collectors` to verify collector tests pass

## Questions?

If you have questions about the contribution terms or licensing, please [open an issue](https://github.com/invoice-collector/invoice-collector/issues/new/choose) or reach out on [Discord](https://discord.gg/dMXTdpxMqY).
