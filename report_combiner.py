import sys
from comparison import report_combiner as _impl

sys.modules[__name__] = _impl
