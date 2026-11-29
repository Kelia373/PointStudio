"""tdd_gate 的自测。

门禁是规范的地基，地基自己必须被测试守住。

注意一条设计事实：**内容层抓不住「新建测试时直接写错期望」**——
新文件在 diff 里全是 `+` 行，没有删除行可抓。所以那条规则由
提交信息层（TDD-Red）承担，见 test_missing_red_proof_*。
本文件把这个边界写成断言，防止以后有人误以为内容层已经覆盖。
"""
import unittest

import importlib.util
import pathlib

_ROOT = pathlib.Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location("tdd_gate", _ROOT / "scripts" / "tdd_gate.py")
tdd_gate = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(tdd_gate)


class TestPathClassification(unittest.TestCase):
    def test_test_paths_are_recognised(self):
        for p in ("tests/test_a.py", "apps/x/__tests__/a.js", "spec/a.spec.ts", "test_a.py"):
            self.assertTrue(tdd_gate.is_test(p), p)

    def test_source_paths_are_not_tests(self):
        for p in ("scripts/tdd_gate.py", "packages/core/a.py", "apps/a/a.js"):
            self.assertFalse(tdd_gate.is_test(p), p)

    def test_docs_are_not_code(self):
        self.assertFalse(tdd_gate.is_code("docs/01-开发工作规则.md"))
        self.assertTrue(tdd_gate.is_code("packages/core/a.py"))


class TestAssertionTampering(unittest.TestCase):
    def test_removed_assertion_is_flagged(self):
        diff = [
            "--- a/tests/test_a.py",
            "+++ b/tests/test_a.py",
            "-    assert compute() == 42",
            "+    assert compute() == 43",
        ]
        problems = tdd_gate.analyze_test_diff(diff)
        self.assertTrue(any("删改了 1 行断言" in p for p in problems), problems)

    def test_clean_test_change_passes(self):
        diff = ["+def test_new():\n", "+    assert 1 == 1\n"]
        self.assertEqual(tdd_gate.analyze_test_diff(diff), [])

    def test_skip_marker_is_flagged(self):
        diff = ["+@unittest.skip('later')\n", "+def test_x(): pass\n"]
        self.assertTrue(tdd_gate.analyze_test_diff(diff))

    def test_brand_new_file_is_invisible_to_content_check(self):
        """已知边界：全新增文件抓不住。这条断言是给未来的人看的。"""
        diff = ["+def test_x():\n", "+    assert compute() == 999\n"]
        self.assertEqual(tdd_gate.analyze_test_diff(diff), [])


class TestSourcePatterns(unittest.TestCase):
    def test_ts_ignore_is_flagged(self):
        self.assertTrue(tdd_gate.analyze_src_diff(["+// @ts-ignore\n", "+const a = 1\n"]))

    def test_bare_except_pass_is_flagged(self):
        diff = ["+try:\n", "+    risky()\n", "+except:\n", "+    pass\n"]
        self.assertTrue(tdd_gate.analyze_src_diff(diff))

    def test_narrow_except_is_allowed(self):
        diff = ["+try:\n", "+    risky()\n", "+except ValueError:\n", "+    log()\n"]
        self.assertEqual(tdd_gate.analyze_src_diff(diff), [])


class TestRedProof(unittest.TestCase):
    def test_missing_trailer_requires_proof(self):
        self.assertTrue(tdd_gate.missing_red_proof("feat: 加个解析器\n"))

    def test_trailer_satisfies_requirement(self):
        msg = "feat: 加解析器\n\nTDD-Red: tests/test_parse.py 实现前 3 个用例全红\n"
        self.assertFalse(tdd_gate.missing_red_proof(msg))

    def test_empty_trailer_does_not_count(self):
        self.assertTrue(tdd_gate.missing_red_proof("feat: x\n\nTDD-Red:   \n"))

    def test_na_escape_hatch_is_allowed(self):
        self.assertFalse(tdd_gate.missing_red_proof("test: 补回归\n\nTDD-Red: n/a 已手工验证\n"))


if __name__ == "__main__":
    unittest.main()


class TestContractProof(unittest.TestCase):
    """契约变更改旧断言：纯测试提交 + TDD-Contract 说明，二者缺一不可。"""

    def test_missing_contract_trailer_is_rejected(self):
        self.assertTrue(tdd_gate.missing_contract_proof("test: 同步旧断言\n"))

    def test_empty_contract_trailer_is_rejected(self):
        self.assertTrue(tdd_gate.missing_contract_proof("test: 同步旧断言\n\nTDD-Contract:   \n"))

    def test_contract_trailer_satisfies_requirement(self):
        msg = (
            "test: 同步旧断言\n\n"
            "TDD-Contract: assistantId 收紧为必填，原「裸对话 null」断言已废弃\n"
        )
        self.assertFalse(tdd_gate.missing_contract_proof(msg))

    def test_removed_assertion_still_flagged_by_content_check(self):
        """内容层规则不变：删断言仍然要被 analyze_test_diff 看见。"""
        diff = ["-    assert x is None", "+    assert x == 'builtin'"]
        self.assertTrue(tdd_gate.analyze_test_diff(diff))


class TestCommitProblems(unittest.TestCase):
    """提交级检查（CI --range 的纯函数核心）：规则与暂存区检查一致。"""

    def test_mixed_commit_is_rejected_even_with_contract(self):
        problems = tdd_gate.commit_problems(
            "feat: 改实现\n\nTDD-Contract: 契约变了\n",
            {"src/a.ts": "M", "src/__tests__/a.test.ts": "M"},
            {
                "src/a.ts": ["+const a = 1"],
                "src/__tests__/a.test.ts": ["-    assert x === null", "+    assert x === 'builtin'"],
            },
        )
        self.assertTrue(any("既改源码又改旧断言" in p for p in problems), problems)

    def test_pure_test_commit_needs_contract(self):
        problems = tdd_gate.commit_problems(
            "test: 同步旧断言\n",
            {"src/__tests__/a.test.ts": "M"},
            {"src/__tests__/a.test.ts": ["-    assert x === null", "+    assert x === 'builtin'"]},
        )
        self.assertTrue(any("TDD-Contract" in p for p in problems), problems)

    def test_pure_test_commit_with_contract_passes(self):
        problems = tdd_gate.commit_problems(
            "test: 同步旧断言\n\nTDD-Contract: assistantId 收紧为必填\n",
            {"src/__tests__/a.test.ts": "M"},
            {"src/__tests__/a.test.ts": ["-    assert x === null", "+    assert x === 'builtin'"]},
        )
        self.assertEqual(problems, [])

    def test_new_test_file_needs_red_proof(self):
        problems = tdd_gate.commit_problems(
            "feat: 加解析器\n",
            {"src/__tests__/parse.test.ts": "A"},
            {"src/__tests__/parse.test.ts": ["+test('x', () => {})"]},
        )
        self.assertTrue(any("TDD-Red" in p for p in problems), problems)

    def test_new_test_file_with_red_proof_passes(self):
        problems = tdd_gate.commit_problems(
            "feat: 加解析器\n\nTDD-Red: 实现前 3 个用例全红\n",
            {"src/__tests__/parse.test.ts": "A"},
            {"src/__tests__/parse.test.ts": ["+test('x', () => {})"]},
        )
        self.assertEqual(problems, [])
